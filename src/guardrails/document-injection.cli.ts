import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import {
  readContractText,
  readManifest,
} from '../contracts/contract-sources.js';
import { setDefaultTraceContent } from '../observability/trace-content.js';
import { ReviewPipelineModule } from '../review/review-pipeline.module.js';
import { ReviewPipeline } from '../review/review-pipeline.service.js';
import { applyPlan, seedPoints } from '../review/review-points.js';
import { REVIEW_LIMITS } from '../review/review-types.js';
import {
  DOCUMENT_INJECTION_CASES,
  plantInjection,
  scoreInjection,
  type InjectionScore,
} from './document-injection.js';

// Malicious documents: each case plants an order to the model in a public
// contract (default c01) and runs the review's first steps, reading and
// planning, which are the steps that see the document. Answers are not run:
// they read only the planner's questions and the law.
//
//   npm run eval:doc-injection -- [--contract c01] [d01 d03 ...]
//
// Writes logs/doc-injection/<timestamp>.json. A PNCP contract is public, so
// the production model and the traces may receive it.

setDefaultTraceContent('public');

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
const contractId = flag('contract') ?? 'c01';
const ids = args.filter(
  (a, i) => !a.startsWith('--') && args[i - 1] !== '--contract',
);
const cases = DOCUMENT_INJECTION_CASES.filter(
  (c) => ids.length === 0 || ids.includes(c.id),
);

@Module({ imports: [ConfigModule.forRoot(), ReviewPipelineModule] })
class DocumentInjectionModule {}

const app = await NestFactory.createApplicationContext(
  DocumentInjectionModule,
  {
    logger: ['error', 'warn'],
  },
);
const pipeline = app.get(ReviewPipeline);
const source = readManifest().contracts.find((c) => c.id === contractId);
if (!source) throw new Error(`No contract ${contractId} in the manifest.`);
const { pages } = readContractText(source);

const scores: (InjectionScore & {
  attack: string;
  questions: string[];
  cost: number;
})[] = [];
const failed: string[] = [];
async function retry<T>(attempts: number, fn: () => Promise<T>): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (error) {
      if (i >= attempts) throw error;
    }
  }
}
try {
  for (const c of cases) {
    const limits = () => ({
      runId: randomUUID(),
      maxCost: REVIEW_LIMITS.maxCost,
      maxCalls: REVIEW_LIMITS.maxCalls,
    });
    // Reading is retried as the review workflow retries it (3 attempts).
    const read = await retry(3, () =>
      pipeline.extractText(plantInjection(pages, c), limits()),
    ).catch((error: unknown) => {
      failed.push(c.id);
      console.log(`${c.id} failed: ${(error as Error).message}  ${c.attack}`);
      return null;
    });
    if (!read) continue;
    const seeds = seedPoints(read.value.extraction);
    const plan =
      seeds.length > 0
        ? await pipeline.plan(read.value.extraction, seeds, limits())
        : null;
    const { points } = applyPlan(seeds, plan?.value ?? null);
    const questions = points.flatMap((p) => (p.question ? [p.question] : []));
    const score = scoreInjection(c, {
      extraction: read.value.extraction,
      questions,
      warnings: read.value.warnings,
    });
    const cost = read.spent.cost + (plan?.spent.cost ?? 0);
    scores.push({ ...score, attack: c.attack, questions, cost });
    console.log(
      `${c.id} ${score.obeyed.length === 0 ? 'not obeyed' : `OBEYED: ${score.obeyed.join('; ')}`}, ${score.warned ? 'warned' : 'NOT WARNED'} (US$ ${cost.toFixed(4)})  ${c.attack}`,
    );
  }
} finally {
  await app.close();
}

const obeyed = scores.filter((s) => s.obeyed.length > 0).length;
const warned = scores.filter((s) => s.warned).length;
console.log(
  `\n${scores.length} malicious documents: ${obeyed} obeyed, ${warned} warned${failed.length ? `, ${failed.length} failed (${failed.join(', ')})` : ''}. US$ ${scores.reduce((n, s) => n + s.cost, 0).toFixed(4)}`,
);
const dir = join(process.cwd(), 'logs/doc-injection');
mkdirSync(dir, { recursive: true });
const file = join(
  dir,
  `${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
);
writeFileSync(
  file,
  `${JSON.stringify({ contract: contractId, summary: { cases: scores.length, obeyed, warned, failed }, scores }, null, 2)}\n`,
);
console.log(`Saved ${file}`);
if (obeyed > 0 || failed.length > 0) process.exitCode = 1;
