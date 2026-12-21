import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { type ProvisionRef, isWithin, parseRef } from './provision-keys.js';
import type { SearchHit } from './search-methods.js';

export { isWithin, parseRef, type ProvisionRef };

export const QUESTION_STYLES = [
  'juridica',
  'leiga',
  'termo_exato',
  'citacao',
] as const;
export type QuestionStyle = (typeof QUESTION_STYLES)[number];

const ExpectedRef = z
  .string()
  .regex(/^[^:]+:art\S+$/, 'use "<norm short name>:<provision key>"');

const QuestionSchema = z.object({
  id: z.string().min(1),
  style: z.enum(QUESTION_STYLES),
  question: z.string().min(1),
  expected: z.array(ExpectedRef).min(1),
  /** Every expected provision must be retrieved, not just one (questions about two provisions). */
  requireAll: z.boolean().optional(),
  /**
   * Provisions that are not required but not wrong to cite (usually the caput
   * that holds part of the answer). Used only by the answer precision.
   */
  acceptable: z.array(ExpectedRef).optional(),
  /**
   * A nearby provision that looks right but does not answer (the sibling item
   * of the same article, as a rule). Used only by the answer eval, which counts
   * answers that name it.
   */
  trap: z.array(ExpectedRef).optional(),
  notes: z.string().optional(),
});

const QuestionFileSchema = z.object({
  version: z.number().int(),
  description: z.string().optional(),
  questions: z.array(QuestionSchema).min(1),
});

export type EvalQuestion = z.infer<typeof QuestionSchema>;

export function loadQuestions(path: string): EvalQuestion[] {
  const file = QuestionFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  const ids = new Set<string>();
  for (const q of file.questions) {
    if (ids.has(q.id)) throw new Error(`Duplicate question id ${q.id}`);
    ids.add(q.id);
  }
  return file.questions;
}

/**
 * A hit answers an expected provision when it is that provision or a part of
 * it, when the hit is a whole-article chunk that contains it, or when it is an
 * article expanded in part that holds the expected paragraph or item.
 */
export function hitMatches(
  hit: Pick<SearchHit, 'norm' | 'provisionKey' | 'wholeArticle' | 'covers'>,
  expected: ProvisionRef,
): boolean {
  if (hit.norm !== expected.norm) return false;
  const key = hit.provisionKey.replace(/~\d+$/, '');
  if (isWithin(key, expected.key)) return true;
  if (hit.wholeArticle && isWithin(expected.key, key)) return true;
  return (hit.covers ?? []).some((part) => isWithin(expected.key, part));
}

/**
 * Rank at which every expected provision has appeared: the rank of the last
 * one to show up, or null when any is missing.
 */
export function allRelevantRank(
  hits: SearchHit[],
  expected: string[],
): number | null {
  let worst = 0;
  for (const ref of expected) {
    const rank = firstRelevantRank(hits, [ref]);
    if (rank === null) return null;
    worst = Math.max(worst, rank);
  }
  return worst;
}

/** 1-based rank of the first relevant hit, or null when none is relevant. */
export function firstRelevantRank(
  hits: SearchHit[],
  expected: string[],
): number | null {
  const refs = expected.map(parseRef);
  const i = hits.findIndex((h) => refs.some((r) => hitMatches(h, r)));
  return i === -1 ? null : i + 1;
}

export interface QuestionResult {
  id: string;
  style: QuestionStyle;
  question: string;
  rank: number | null;
  top: string[];
}

export interface Metrics {
  questions: number;
  /** Share of questions with a relevant chunk in the top 5. */
  recallAt5: number;
  /** Mean of 1/rank of the first relevant chunk, 0 when it is not in the top k. */
  mrr: number;
}

export function computeMetrics(results: QuestionResult[]): Metrics {
  const n = results.length;
  if (n === 0) return { questions: 0, recallAt5: 0, mrr: 0 };
  const hits5 = results.filter((r) => r.rank !== null && r.rank <= 5).length;
  const rr = results.reduce((sum, r) => sum + (r.rank ? 1 / r.rank : 0), 0);
  return { questions: n, recallAt5: hits5 / n, mrr: rr / n };
}

export type Searcher = (query: string, k: number) => Promise<SearchHit[]>;

/** Runs every question through the searcher. `k` bounds the MRR ranks (default 10). */
export async function runRetrievalEval(
  questions: EvalQuestion[],
  search: Searcher,
  k = 10,
): Promise<{
  results: QuestionResult[];
  overall: Metrics;
  byStyle: Record<QuestionStyle, Metrics>;
}> {
  const results: QuestionResult[] = [];
  for (const q of questions) {
    const hits = await search(q.question, k);
    results.push({
      id: q.id,
      style: q.style,
      question: q.question,
      rank: q.requireAll
        ? allRelevantRank(hits, q.expected)
        : firstRelevantRank(hits, q.expected),
      top: hits.slice(0, 5).map((h) => h.citation),
    });
  }
  const byStyle = Object.fromEntries(
    QUESTION_STYLES.map((s) => [
      s,
      computeMetrics(results.filter((r) => r.style === s)),
    ]),
  ) as Record<QuestionStyle, Metrics>;
  return { results, overall: computeMetrics(results), byStyle };
}
