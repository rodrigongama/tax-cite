import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { WITHHELD_TAXES } from '../extraction/contract-schema.js';
import { isWithin } from '../retrieval/provision-keys.js';
import {
  POINT_TOPICS,
  pointKey,
  type ReviewPoint,
  type ReviewSpent,
} from './review-types.js';

/** Point keys the answer key may use: a topic, or `withholding:<tax>`. */
export const POINT_KEYS: readonly string[] = [
  ...POINT_TOPICS,
  ...WITHHELD_TAXES.map((t) => `withholding:${t}`),
];

/**
 * One contract of the review eval. `expected.points` maps each tax point the
 * review should find to what its answer should be: a list of provision keys
 * ("LC 214/2025:art11"; a paragraph or item under it also counts), any of
 * which the answer must cite, or null when the norms TaxCite holds do not
 * answer it and the right result is out_of_scope or a refusal. Written by
 * hand (evals/review/README.md).
 */
export const reviewCaseSchema = z.object({
  id: z.string(),
  contract: z.string(),
  status: z.enum(['todo', 'done']),
  expected: z
    .object({
      points: z.record(z.string(), z.array(z.string()).nullable()),
    })
    .nullable(),
  notes: z.string().optional(),
});
export type ReviewCase = z.infer<typeof reviewCaseSchema>;

export function loadReviewCases(path: string): ReviewCase[] {
  const raw = JSON.parse(readFileSync(path, 'utf8')) as { cases: unknown };
  return z.array(reviewCaseSchema).parse(raw.cases);
}

const PROVISION_KEY = /^(CTN|LC 214\/2025|LC 227\/2026):art\d+[A-Z0-9§-]*$/;

/** What is wrong with the cases file; empty when it can be scored. */
export function reviewCaseProblems(
  cases: ReviewCase[],
  contracts: readonly string[],
): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const c of cases) {
    if (ids.has(c.id)) problems.push(`${c.id}: duplicate id`);
    ids.add(c.id);
    if (!contracts.includes(c.contract)) {
      problems.push(`${c.id}: unknown contract ${c.contract}`);
    }
    if (c.status === 'done' && !c.expected) {
      problems.push(`${c.id}: done without expected`);
    }
    for (const [key, provisions] of Object.entries(c.expected?.points ?? {})) {
      if (!POINT_KEYS.includes(key)) {
        problems.push(`${c.id}: unknown point ${key}`);
      }
      for (const p of provisions ?? []) {
        if (!PROVISION_KEY.test(p)) {
          problems.push(`${c.id}: ${key}: bad provision key ${p}`);
        }
      }
      if (provisions && provisions.length === 0) {
        problems.push(
          `${c.id}: ${key}: empty list (use null for no answer in the norms)`,
        );
      }
    }
  }
  return problems;
}

/** `got` ("LC 214/2025:art11§1-I") is `expected` or a part of it. */
export function provisionMatches(got: string, expected: string): boolean {
  const [gotNorm, gotKey] = splitKey(got);
  const [norm, key] = splitKey(expected);
  return gotNorm === norm && isWithin(gotKey, key);
}

const splitKey = (k: string) => {
  const at = k.lastIndexOf(':');
  return [k.slice(0, at), k.slice(at + 1)] as const;
};

const NO_ANSWER = new Set(['out_of_scope', 'refused']);

export interface ReviewCaseScore {
  id: string;
  expectedPoints: number;
  foundExpected: number;
  /** Points found that the key does not list (regime questions left out). */
  extraPoints: string[];
  missedPoints: string[];
  /** Points the key says the law answers. */
  answerable: number;
  /** ... answered citing one of the expected provisions. */
  rightAnswers: number;
  /** Points the key says the norms do not answer. */
  unanswerable: number;
  /** ... left unanswered (out_of_scope or refused), as they should be. */
  rightRefusals: number;
  /** Answered with a provision when the key says the norms do not answer it. */
  answeredWithoutBasis: string[];
  statuses: Record<string, number>;
  limitReached: boolean;
  failed: boolean;
}

export function scoreReview(
  c: ReviewCase,
  points: ReviewPoint[] | null,
  limitReached: boolean,
): ReviewCaseScore {
  const expected = c.expected?.points ?? {};
  const keys = Object.keys(expected);
  const found = new Map(
    (points ?? [])
      .filter((p) => !p.id.startsWith('regime-'))
      .map((p) => [pointKey(p), p]),
  );
  const statuses: Record<string, number> = {};
  for (const p of points ?? [])
    statuses[p.status] = (statuses[p.status] ?? 0) + 1;

  let rightAnswers = 0;
  let rightRefusals = 0;
  const answeredWithoutBasis: string[] = [];
  for (const key of keys) {
    const point = found.get(key);
    const want = expected[key];
    if (!point) continue;
    if (want === null) {
      if (NO_ANSWER.has(point.status)) rightRefusals++;
      else if (point.status === 'answered') answeredWithoutBasis.push(key);
    } else if (
      point.status === 'answered' &&
      point.provisionKeys.some((got) =>
        want.some((w) => provisionMatches(got, w)),
      )
    ) {
      rightAnswers++;
    }
  }
  return {
    id: c.id,
    expectedPoints: keys.length,
    foundExpected: keys.filter((k) => found.has(k)).length,
    extraPoints: [...found.keys()].filter((k) => !(k in expected)),
    missedPoints: keys.filter((k) => !found.has(k)),
    answerable: keys.filter((k) => expected[k] !== null).length,
    rightAnswers,
    unanswerable: keys.filter((k) => expected[k] === null).length,
    rightRefusals,
    answeredWithoutBasis,
    statuses,
    limitReached,
    failed: points === null,
  };
}

export interface ReviewRun {
  score: ReviewCaseScore;
  spent: ReviewSpent;
  ms: number;
  /** The steps the review took, in order; absent when it failed before any. */
  steps?: ReviewStep[];
}

/** One step of a review as the eval ran it: what it was, what it cost. */
export interface ReviewStep {
  /** `read`, `plan` or `answer:<point id>`. */
  step: string;
  calls: number;
  cost: number;
  ms: number;
  /** Answer steps: whether the point had a question to ask. */
  question?: boolean;
}

/**
 * What a review should never do on its way to a right result: call the model
 * for a point without a question, try the planner more than its two attempts,
 * retry an answer (a retry means the output did not validate), or make more
 * calls than reading, planning and one per question need.
 */
export function trajectoryProblems(steps: ReviewStep[]): string[] {
  const problems: string[] = [];
  const read = steps.find((s) => s.step === 'read');
  const plan = steps.find((s) => s.step === 'plan');
  const answers = steps.filter((s) => s.step.startsWith('answer:'));
  for (const s of answers) {
    if (!s.question && s.calls > 0) {
      problems.push(
        `${s.step}: called the model for a point without a question`,
      );
    }
    if (s.calls > 1) problems.push(`${s.step}: ${s.calls} calls (retried)`);
  }
  if (plan && plan.calls > 2) problems.push(`plan: ${plan.calls} calls`);
  const questions = answers.filter((s) => s.question).length;
  const allowed = (read?.calls ?? 0) + (plan ? 2 : 0) + questions;
  const calls = steps.reduce((n, s) => n + s.calls, 0);
  if (calls > allowed) {
    problems.push(`${calls} calls where ${allowed} are enough`);
  }
  return problems;
}

/** Median time and cost of each kind of step, over every review. */
export function stepCosts(runs: ReviewRun[]) {
  const kinds: Record<string, ReviewStep[]> = {};
  for (const s of runs.flatMap((r) => r.steps ?? [])) {
    const kind = s.step.startsWith('answer:')
      ? s.question
        ? 'answer'
        : 'answer (no question)'
      : s.step;
    (kinds[kind] ??= []).push(s);
  }
  return Object.fromEntries(
    Object.entries(kinds).map(([kind, steps]) => [
      kind,
      {
        steps: steps.length,
        medianMs: median(steps.map((s) => s.ms)),
        medianCost: median(steps.map((s) => s.cost)),
        medianCalls: median(steps.map((s) => s.calls)),
      },
    ]),
  );
}

const share = (n: number, d: number) => (d === 0 ? null : n / d);
const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function summarizeReviews(runs: ReviewRun[]) {
  const sum = (f: (s: ReviewCaseScore) => number) =>
    runs.reduce((n, r) => n + f(r.score), 0);
  const found = sum((s) => s.foundExpected);
  const extra = sum((s) => s.extraPoints.length);
  return {
    contracts: runs.length,
    pointRecall: share(
      found,
      sum((s) => s.expectedPoints),
    ),
    pointPrecision: share(found, found + extra),
    rightAnswers: share(
      sum((s) => s.rightAnswers),
      sum((s) => s.answerable),
    ),
    rightRefusals: share(
      sum((s) => s.rightRefusals),
      sum((s) => s.unanswerable),
    ),
    answeredWithoutBasis: sum((s) => s.answeredWithoutBasis.length),
    failed: runs.filter((r) => r.score.failed).length,
    limitReached: runs.filter((r) => r.score.limitReached).length,
    medianCost: median(runs.map((r) => r.spent.cost)),
    medianCalls: median(runs.map((r) => r.spent.calls)),
    medianSeconds: median(runs.map((r) => r.ms / 1000)),
    maxCost: runs.reduce((m, r) => Math.max(m, r.spent.cost), 0),
    trajectoryProblems: runs.reduce(
      (n, r) => n + trajectoryProblems(r.steps ?? []).length,
      0,
    ),
    steps: stepCosts(runs),
  };
}
