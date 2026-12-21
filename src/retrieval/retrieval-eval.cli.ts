import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { getDrizzleToken } from '@nestjs/drizzle';
import { and, eq, sql } from 'drizzle-orm';
import {
  ANSWER_SOURCES,
  ARTICLE_CANDIDATES,
} from '../answer/answer.service.js';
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
import {
  DEFAULT_RERANK_CANDIDATES,
  type RetrievalTimings,
} from './hybrid-search.js';
import { RetrievalService } from './retrieval.service.js';
import type { SearchHit } from './search-methods.js';

// Run with `npm run eval:retrieval`. Searches each question of
// evals/retrieval/questions.json through RetrievalService and prints recall@5
// and MRR for rerank (the default: cited + reranked semantic candidates) and
// the two steps it builds on, routed (cited + semantic) and semantic, overall
// and by question style, plus the latency of each stage. One embedding call
// and one rerank call per question (a few cents). Last, it compares what the
// answer model would read: the top 6 chunks, or the articles of the top 10
// chunks (at most 6). Keyword search, hybrid fusion and other rerank pool sizes
// were measured once and left out; README, "Design decisions", has the numbers.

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
  const cache = new Map<
    string,
    Awaited<ReturnType<typeof retrieval.searchAll>>
  >();
  const timings: RetrievalTimings[] = [];
  for (const [i, q] of questions.entries()) {
    const all = await retrieval.searchAll(q.question, K, { rerank: true });
    if (!all.rerank) {
      throw new Error(`Reranker failed on ${q.id}: ${all.rerankError}`);
    }
    cache.set(q.question, all);
    timings.push(all.timings);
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
  // The default (rerank) and the two steps it builds on, to see what each adds.
  const variants: Record<string, (query: string) => SearchHit[]> = {
    rerank: (query) => cache.get(query)!.rerank!,
    routed: (query) => cache.get(query)!.routed,
    semantic: (query) => cache.get(query)!.semantic,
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

  // What the answer model reads: 6 chunks, or up to 6 articles grown from the
  // top 10 chunks. Coverage = the expected provisions are inside the sources
  // (all of them with requireAll), whatever their rank.
  const articles = new Map<string, SearchHit[]>();
  for (const q of questions) {
    articles.set(
      q.question,
      await retrieval.expandToArticles(
        cache.get(q.question)!.rerank!.slice(0, ARTICLE_CANDIDATES),
        ANSWER_SOURCES,
      ),
    );
  }
  const contexts: Record<string, (query: string) => SearchHit[]> = {
    chunks: (query) => cache.get(query)!.rerank!.slice(0, ANSWER_SOURCES),
    articles: (query) => articles.get(query)!,
  };
  const coverage: Record<string, { covered: Set<string>; row: object }> = {};
  for (const [name, sources] of Object.entries(contexts)) {
    const { results } = await runRetrievalEval(
      questions,
      async (query) => sources(query),
      ANSWER_SOURCES,
    );
    const share = (style?: string) => {
      const rs = results.filter((r) => !style || r.style === style);
      return (rs.filter((r) => r.rank !== null).length / rs.length).toFixed(2);
    };
    const chars = questions.map((q) =>
      sources(q.question).reduce((n, h) => n + h.content.length, 0),
    );
    coverage[name] = {
      covered: new Set(results.filter((r) => r.rank !== null).map((r) => r.id)),
      row: {
        all: share(),
        ...Object.fromEntries(QUESTION_STYLES.map((st) => [st, share(st)])),
        'chars p50': Math.round(pct(chars, 0.5)),
        'chars p95': Math.round(pct(chars, 0.95)),
      },
    };
  }
  console.log(
    `\nWhat the answer model reads (${ANSWER_SOURCES} sources): share of questions whose expected provisions are inside`,
  );
  console.table(
    Object.fromEntries(Object.entries(coverage).map(([k, v]) => [k, v.row])),
  );
  const gained = [...coverage.articles.covered].filter(
    (id) => !coverage.chunks.covered.has(id),
  );
  const lost = [...coverage.chunks.covered].filter(
    (id) => !coverage.articles.covered.has(id),
  );
  console.log(
    `Covered only with articles: ${gained.join(', ') || '-'}\nCovered only with chunks: ${lost.join(', ') || '-'}`,
  );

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
        rerankCandidates: DEFAULT_RERANK_CANDIDATES,
        reranker: retrieval.reranker.model,
        latencyMs: latency,
        summary,
        reports,
        context: Object.fromEntries(
          Object.entries(coverage).map(([k, v]) => [
            k,
            { ...v.row, covered: [...v.covered] },
          ]),
        ),
      },
      null,
      2,
    ),
  );
  console.log(`Details: ${outFile}`);
} finally {
  await app.close();
}
