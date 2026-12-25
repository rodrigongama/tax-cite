import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import {
  readContractText,
  readManifest,
} from '../contracts/contract-sources.js';
import type { RunLimits } from '../llm/llm-gateway.js';
import { ConfigModule } from '@nestjs/config';
import { Module } from '@nestjs/common';
import { limitOf } from './contract-review.workflow.js';
import {
  loadReviewCases,
  type ReviewRun,
  scoreReview,
  summarizeReviews,
} from './review-eval.js';
import { ReviewPipelineModule } from './review-pipeline.module.js';
import { ReviewPipeline, type Spent } from './review-pipeline.service.js';
import {
  applyPlan,
  type Plan,
  seedPoints,
  unansweredPoint,
} from './review-points.js';
import {
  REVIEW_LIMITS,
  type ReviewPoint,
  type ReviewSpent,
} from './review-types.js';

/**
 * End-to-end review eval: for each done case in evals/review/cases.json, runs
 * the review's steps (read, plan, answer) on the contract's extracted text,
 * inside the review's limits, and scores the points against the key. Calls
 * the production model. Usage: npm run eval:review -- [case ids] [--out dir] [--cases file]
 */
const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};
const values = new Set([option('out'), option('cases')].filter(Boolean));
const out =
  option('out') ??
  join('logs/review-eval', new Date().toISOString().replace(/[:.]/g, '-'));
const ids = args.filter((a) => !a.startsWith('--') && !values.has(a));

const cases = loadReviewCases(
  option('cases') ?? 'evals/review/cases.json',
).filter(
  (c) => c.status === 'done' && (ids.length === 0 || ids.includes(c.id)),
);
if (cases.length === 0) {
  console.log(
    'No done cases to run: write the answer key first (evals/review/README.md).',
  );
  process.exit(0);
}
const manifest = readManifest();

@Module({ imports: [ConfigModule.forRoot(), ReviewPipelineModule] })
class ReviewEvalModule {}

const app = await NestFactory.createApplicationContext(ReviewEvalModule, {
  logger: ['error', 'warn'],
});
const pipeline = app.get(ReviewPipeline);
mkdirSync(out, { recursive: true });

/** One review, as the workflow runs it, without the wait for a person. */
async function review(contractId: string) {
  const source = manifest.contracts.find((c) => c.id === contractId)!;
  const runId = randomUUID();
  const spent: ReviewSpent = { cost: 0, calls: 0 };
  const limits = (): RunLimits => ({
    runId,
    maxCost: Math.max(0, REVIEW_LIMITS.maxCost - spent.cost),
    maxCalls: Math.max(0, REVIEW_LIMITS.maxCalls - spent.calls),
  });
  const track = async <T>(fn: () => Promise<Spent<T>>): Promise<T> => {
    try {
      const result = await fn();
      spent.cost += result.spent.cost;
      spent.calls += result.spent.calls;
      return result.value;
    } catch (error) {
      const partial = (error as { spent?: ReviewSpent }).spent;
      if (partial) {
        spent.cost += partial.cost;
        spent.calls += partial.calls;
      }
      throw error;
    }
  };

  const { pages } = readContractText(source);
  const read = await track(() => pipeline.extractText(pages, limits()));
  const seeds = seedPoints(read.extraction);
  let plan: Plan | null = null;
  if (seeds.length > 0) {
    plan = await track(() =>
      pipeline.plan(read.extraction, seeds, limits()),
    ).catch(() => null);
  }
  const { points: planned } = applyPlan(seeds, plan);
  const points: ReviewPoint[] = [];
  let limitReached: 'cost' | 'calls' | null = null;
  for (const point of planned) {
    if (limitReached) {
      points.push(unansweredPoint(point, 'skipped'));
      continue;
    }
    try {
      points.push(await track(() => pipeline.answerPoint(point, limits())));
    } catch (error) {
      limitReached = limitOf(error);
      points.push(unansweredPoint(point, limitReached ? 'skipped' : 'failed'));
    }
  }
  return {
    points,
    planned: plan !== null,
    limitReached,
    spent,
    warnings: read.warnings,
  };
}

const runs: ReviewRun[] = [];
for (const c of cases) {
  const started = Date.now();
  let result: Awaited<ReturnType<typeof review>> | null = null;
  let error: string | null = null;
  try {
    result = await review(c.contract);
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }
  const ms = Date.now() - started;
  const score = scoreReview(
    c,
    result?.points ?? null,
    result?.limitReached != null,
  );
  runs.push({ score, spent: result?.spent ?? { cost: 0, calls: 0 }, ms });
  writeFileSync(
    join(out, `${c.id}.json`),
    `${JSON.stringify({ id: c.id, contract: c.contract, ms, error, score, ...result }, null, 2)}\n`,
  );
  console.log(
    `${c.id} ${error ? `failed: ${error}` : `${score.foundExpected}/${score.expectedPoints} points, ${score.rightAnswers}/${score.answerable} answers, ${score.rightRefusals}/${score.unanswerable} refusals${score.answeredWithoutBasis.length ? `, answered without basis: ${score.answeredWithoutBasis.join(', ')}` : ''}`} (US$ ${(result?.spent.cost ?? 0).toFixed(4)}, ${(ms / 1000).toFixed(0)} s)`,
  );
}
await app.close();

const s = summarizeReviews(runs);
const pct = (x: number | null) =>
  x === null ? 'n/a' : `${(x * 100).toFixed(0)}%`;
writeFileSync(join(out, 'summary.json'), `${JSON.stringify(s, null, 2)}\n`);
console.log(`
Contracts: ${s.contracts} (${s.failed} failed, ${s.limitReached} stopped at a limit)
Point recall: ${pct(s.pointRecall)}   precision: ${pct(s.pointPrecision)}
Right answers: ${pct(s.rightAnswers)}   right refusals: ${pct(s.rightRefusals)}   answered without basis: ${s.answeredWithoutBasis}
Per contract (median): US$ ${s.medianCost?.toFixed(4) ?? 'n/a'}, ${s.medianCalls ?? 'n/a'} calls, ${s.medianSeconds?.toFixed(0) ?? 'n/a'} s; max US$ ${s.maxCost.toFixed(4)}
Runs saved to ${out}`);
