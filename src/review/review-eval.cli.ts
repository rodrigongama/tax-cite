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
  type ReviewStep,
  scoreReview,
  summarizeReviews,
  trajectoryProblems,
} from './review-eval.js';
import { ReviewPipelineModule } from './review-pipeline.module.js';
import { ReviewPipeline, type Spent } from './review-pipeline.service.js';
import {
  applyPlan,
  type Plan,
  seedPoints,
  unansweredPoint,
  PLAN_PROMPT,
} from './review-points.js';
import {
  REVIEW_LIMITS,
  type ReviewPoint,
  type ReviewSpent,
} from './review-types.js';
import { setDefaultTraceContent } from '../observability/trace-content.js';
import { ANSWER_PROMPT } from '../answer/answer-prompt.js';
import { EXTRACTION_PROMPT } from '../extraction/extraction-prompt.js';
import { promptLabel } from '../llm/prompt-version.js';

/**
 * End-to-end review eval: for each done case in evals/review/cases.json, runs
 * the review's steps (read, plan, answer) on the contract's extracted text,
 * inside the review's limits, and scores the points against the key. Calls
 * the production model. Usage: npm run eval:review -- [case ids] [--out dir] [--cases file]
 */
// Eval sets and PNCP contracts are public: their traces may carry the text.
setDefaultTraceContent('public');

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
  const steps: ReviewStep[] = [];
  const limits = (): RunLimits => ({
    runId,
    maxCost: Math.max(0, REVIEW_LIMITS.maxCost - spent.cost),
    maxCalls: Math.max(0, REVIEW_LIMITS.maxCalls - spent.calls),
  });
  const track = async <T>(
    step: Omit<ReviewStep, 'calls' | 'cost' | 'ms'>,
    fn: () => Promise<Spent<T>>,
  ): Promise<T> => {
    const started = Date.now();
    const count = (used: ReviewSpent) => {
      spent.cost += used.cost;
      spent.calls += used.calls;
      steps.push({ ...step, ...used, ms: Date.now() - started });
    };
    try {
      const result = await fn();
      count(result.spent);
      return result.value;
    } catch (error) {
      count((error as { spent?: ReviewSpent }).spent ?? { cost: 0, calls: 0 });
      throw error;
    }
  };

  const { pages } = readContractText(source);
  const read = await track({ step: 'read' }, () =>
    pipeline.extractText(pages, limits()),
  );
  const seeds = seedPoints(read.extraction);
  let plan: Plan | null = null;
  if (seeds.length > 0) {
    plan = await track({ step: 'plan' }, () =>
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
      points.push(
        await track(
          { step: `answer:${point.id}`, question: Boolean(point.question) },
          () => pipeline.answerPoint(point, limits()),
        ),
      );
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
    steps,
    trajectory: trajectoryProblems(steps),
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
  runs.push({
    score,
    spent: result?.spent ?? { cost: 0, calls: 0 },
    ms,
    steps: result?.steps,
  });
  writeFileSync(
    join(out, `${c.id}.json`),
    `${JSON.stringify({ id: c.id, contract: c.contract, ms, error, score, ...result }, null, 2)}\n`,
  );
  console.log(
    `${c.id} ${error ? `failed: ${error}` : `${score.foundExpected}/${score.expectedPoints} points, ${score.rightAnswers}/${score.answerable} answers, ${score.rightRefusals}/${score.unanswerable} refusals${score.answeredWithoutBasis.length ? `, answered without basis: ${score.answeredWithoutBasis.join(', ')}` : ''}${result?.trajectory.length ? `, trajectory: ${result.trajectory.join('; ')}` : ''}`} (US$ ${(result?.spent.cost ?? 0).toFixed(4)}, ${(ms / 1000).toFixed(0)} s)`,
  );
}
await app.close();

const s = summarizeReviews(runs);
const pct = (x: number | null) =>
  x === null ? 'n/a' : `${(x * 100).toFixed(0)}%`;
// The prompts this run used, so two runs can be compared by version.
const prompts = [EXTRACTION_PROMPT, PLAN_PROMPT, ANSWER_PROMPT].map(
  promptLabel,
);
writeFileSync(
  join(out, 'summary.json'),
  `${JSON.stringify({ ...s, prompts }, null, 2)}\n`,
);
console.log(`
Contracts: ${s.contracts} (${s.failed} failed, ${s.limitReached} stopped at a limit)
Point recall: ${pct(s.pointRecall)}   precision: ${pct(s.pointPrecision)}
Right answers: ${pct(s.rightAnswers)}   right refusals: ${pct(s.rightRefusals)}   answered without basis: ${s.answeredWithoutBasis}
Trajectory problems: ${s.trajectoryProblems}
Per contract (median): US$ ${s.medianCost?.toFixed(4) ?? 'n/a'}, ${s.medianCalls ?? 'n/a'} calls, ${s.medianSeconds?.toFixed(0) ?? 'n/a'} s; max US$ ${s.maxCost.toFixed(4)}
Runs saved to ${out}`);
