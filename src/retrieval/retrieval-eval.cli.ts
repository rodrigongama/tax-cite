import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { getDrizzleToken } from '@nestjs/drizzle';
import { and, eq, sql } from 'drizzle-orm';
import { AppModule } from '../app.module.js';
import type { Database } from '../db/database.js';
import { norm, provision } from '../db/schema.js';
import {
  QUESTION_STYLES,
  type EvalQuestion,
  loadQuestions,
  parseRef,
  runRetrievalEval,
} from './retrieval-eval.js';
import { mergeCited } from './citation-lookup.js';
import { type RetrievalTimings, fuseRrf } from './hybrid-search.js';
import { rerankHits, unionHits } from './reranker.js';
import { RetrievalService } from './retrieval.service.js';
import type { SearchHit } from './search-methods.js';

// Run with `npm run eval:retrieval`. Searches each question of
// evals/retrieval/questions.json through RetrievalService and prints recall@5
// and MRR for rerank (the default: cited + reranked semantic candidates),
// routed (cited + semantic), semantic, keyword (FTS) and hybrid search,
// overall and by question style. Embeds 118 questions and makes two rerank
// calls per question (a few cents).
const QUESTIONS = join(process.cwd(), 'evals/retrieval/questions.json');

/** A typo in the answer key would count as a miss forever; fail instead. */
async function checkKeysExist(db: Database, questions: EvalQuestion[]) {
  const missing: string[] = [];
  for (const ref of new Set(questions.flatMap((q) => q.expected))) {
    const { norm: shortName, key } = parseRef(ref);
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(provision)
      .innerJoin(norm, eq(norm.id, provision.normId))
      .where(and(eq(norm.shortName, shortName), eq(provision.key, key)));
    if (row.n === 0) missing.push(ref);
  }
  if (missing.length > 0) {
    throw new Error(
      `Answer key points to unknown provisions: ${missing.join(', ')}`,
    );
  }
}

const app = await NestFactory.createApplicationContext(AppModule, {
  logger: ['error', 'warn'],
});

try {
  const questions = loadQuestions(QUESTIONS);
  await checkKeysExist(app.get<Database>(getDrizzleToken()), questions);

  const retrieval = app.get(RetrievalService);
  // One embedding call per question; every method reads the same candidates.
  const K = 10;
  const CANDIDATES = 50;
  const RERANK_CANDIDATES = 20;
  const cache = new Map<
    string,
    Awaited<ReturnType<typeof retrieval.searchAll>>
  >();
  // Eval-only variant: the reranker over 20 semantic + 20 keyword candidates
  // (the same budget of 40), to keep checking whether keyword candidates help.
  const rerankKeyword = new Map<string, SearchHit[]>();
  const timings: RetrievalTimings[] = [];
  for (const [i, q] of questions.entries()) {
    const all = await retrieval.searchAll(q.question, CANDIDATES, {
      rerank: true,
    });
    if (!all.rerank) {
      throw new Error(`Reranker failed on ${q.id}: ${all.rerankError}`);
    }
    cache.set(q.question, all);
    timings.push(all.timings);
    rerankKeyword.set(
      q.question,
      mergeCited(
        all.cited,
        await rerankHits(
          retrieval.reranker,
          q.question,
          unionHits(
            all.candidates.semantic.slice(0, RERANK_CANDIDATES),
            all.candidates.keyword.slice(0, RERANK_CANDIDATES),
          ),
        ),
        CANDIDATES,
      ),
    );
    if ((i + 1) % 20 === 0) console.log(`${i + 1}/${questions.length}`);
  }
  console.log(`Reranker: ${retrieval.reranker.model}`);
  // Latency of the default pipeline, per stage (questions run one at a time).
  const pct = (values: number[], p: number) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  };
  const latency = Object.fromEntries(
    (['embedMs', 'searchMs', 'rerankMs', 'totalMs'] as const).map((stage) => {
      const values = timings.map((t) => t[stage] ?? 0);
      return [
        stage.replace('Ms', ''),
        {
          p50: Math.round(pct(values, 0.5)),
          p95: Math.round(pct(values, 0.95)),
        },
      ];
    }),
  );
  console.table(latency);
  // Each method (rerank is the default), plus eval-only variants: the reranker
  // with keyword candidates, and hybrid with the semantic list weighted twice.
  const variants: Record<string, (query: string) => SearchHit[]> = {
    rerank: (query) => cache.get(query)!.rerank!,
    'rerank + keyword': (query) => rerankKeyword.get(query)!,
    routed: (query) => cache.get(query)!.routed,
    semantic: (query) => cache.get(query)!.semantic,
    keyword: (query) => cache.get(query)!.keyword,
    hybrid: (query) => cache.get(query)!.hybrid,
    'hybrid 2:1': (query) =>
      fuseRrf([cache.get(query)!.semantic, cache.get(query)!.keyword], {
        weights: [2, 1],
      }),
  };
  const METHODS = Object.keys(variants);
  const reports = Object.fromEntries(
    await Promise.all(
      METHODS.map(async (method) => [
        method,
        await runRetrievalEval(
          questions,
          async (query) => variants[method](query).slice(0, K),
          K,
        ),
      ]),
    ),
  ) as Record<string, Awaited<ReturnType<typeof runRetrievalEval>>>;

  console.table(
    questions.map((q, i) => ({
      id: q.id,
      style: q.style,
      ...Object.fromEntries(
        METHODS.map((m) => [m, reports[m].results[i].rank ?? 'miss']),
      ),
    })),
  );

  const summary = METHODS.flatMap((method) =>
    (['all', ...QUESTION_STYLES] as const).map((style) => {
      const m =
        style === 'all'
          ? reports[method].overall
          : reports[method].byStyle[style];
      return {
        method,
        style,
        questions: m.questions,
        'recall@5': m.recallAt5.toFixed(2),
        MRR: m.mrr.toFixed(2),
      };
    }),
  );
  console.table(summary);

  const outDir = join(process.cwd(), 'logs');
  mkdirSync(outDir, { recursive: true });
  const outFile = join(
    outDir,
    `retrieval-eval-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
  );
  writeFileSync(
    outFile,
    JSON.stringify(
      {
        k: K,
        candidates: CANDIDATES,
        reranker: retrieval.reranker.model,
        latencyMs: latency,
        summary,
        reports,
      },
      null,
      2,
    ),
  );
  console.log(`Details: ${outFile}`);
} finally {
  await app.close();
}
