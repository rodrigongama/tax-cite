import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { extractCitations } from '../retrieval/citations.js';
import { articleKey, isWithin } from '../retrieval/provision-keys.js';
import {
  hitMatches,
  loadQuestions,
  parseRef,
} from '../retrieval/retrieval-eval.js';
import type { AnswerResult, AnswerStatus } from './answer.service.js';

/**
 * How the provisions an answer names compare with the answer key:
 * - exact: it names an expected provision or a part of it;
 * - article: it names only the expected article, not the paragraph or item;
 * - other_part: it names another part of the expected article (a neighboring
 *   item), which a source-level check cannot see once sources are articles;
 * - none: it names provisions, but no part of an expected article;
 * - unnamed: it names no provision at all (only [S1]), so it cannot be checked.
 */
export type ProvisionMatch =
  'exact' | 'article' | 'other_part' | 'none' | 'unnamed';

type Named = { norm: string | null; key: string };

/**
 * The provisions an answer names: the ones the model declared (and the
 * service kept), or, for answers without them (older logs), the citations
 * written in its text, with the law of its sources when the text omits it.
 */
export function namedProvisions(result: AnswerResult): {
  named: Named[];
  from: 'declared' | 'text';
} {
  if (result.provisions && result.provisions.length > 0) {
    return { named: result.provisions, from: 'declared' };
  }
  const norms = [...new Set(result.sources.map((s) => s.norm))];
  return {
    named: extractCitations(result.text).map((c) => ({
      norm: c.norm ?? (norms.length === 1 ? norms[0] : null),
      key: c.key,
    })),
    from: 'text',
  };
}

export function provisionMatch(
  expected: string[],
  named: Named[],
): ProvisionMatch {
  if (named.length === 0) return 'unnamed';
  const refs = expected.map(parseRef);
  const sameArticle = (n: Named, r: { norm: string; key: string }) =>
    n.norm === r.norm && articleKey(n.key) === articleKey(r.key);
  if (
    refs.some((r) =>
      named.some((n) => n.norm === r.norm && isWithin(n.key, r.key)),
    )
  ) {
    return 'exact';
  }
  if (
    refs.some((r) =>
      named.some(
        (n) =>
          sameArticle(n, r) &&
          !isWithin(n.key, r.key) &&
          !isWithin(r.key, n.key),
      ),
    )
  ) {
    return 'other_part';
  }
  return refs.some((r) => named.some((n) => sameArticle(n, r)))
    ? 'article'
    : 'none';
}

/**
 * The share of the provisions an answer names that are in the key (an
 * expected provision or a part of it), and the ones that are not. Only for
 * keys below the article ("LC 214/2025:art26-IV"): with an article-level key
 * any part of the article counts, so precision would always be 1. A provision
 * named at article level when the key is an item counts as off the key: it
 * does not say which item holds the answer. Off the key is not always wrong:
 * a key can miss a provision that also holds the answer, so read each one.
 * Provisions in `acceptable` (a caput that holds part of the answer) are not
 * counted as off the key.
 */
export function provisionPrecision(
  expected: string[],
  named: Named[],
  acceptable: string[] = [],
): { precision: number | null; offKey: string[] } {
  const refs = expected.map(parseRef);
  if (named.length === 0 || refs.every((r) => r.key === articleKey(r.key))) {
    return { precision: null, offKey: [] };
  }
  // Acceptable provisions count only as themselves: the caput "art127" does
  // not open the whole article.
  const extra = acceptable.map(parseRef);
  const offKey = named
    .filter(
      (n) =>
        !refs.some((r) => r.norm === n.norm && isWithin(n.key, r.key)) &&
        !extra.some((r) => r.norm === n.norm && r.key === n.key),
    )
    .map((n) => `${n.norm ?? '?'}:${n.key}`);
  return { precision: (named.length - offKey.length) / named.length, offKey };
}

/**
 * The traps an answer names: a trap at article level (a caput) only when named
 * exactly, since naming "art. 138" does not say which part; one below the
 * article also with its parts ("art. 26, § 1º, IV" covers its alíneas).
 */
export function trapsNamed(trap: string[], named: Named[]): string[] {
  return trap.filter((t) => {
    const r = parseRef(t);
    return named.some(
      (n) =>
        n.norm === r.norm &&
        (n.key === r.key ||
          (r.key !== articleKey(r.key) && isWithin(n.key, r.key))),
    );
  });
}

const NegativeSchema = z.object({
  id: z.string().min(1),
  style: z.string().min(1),
  question: z.string().min(1),
  expectedStatus: z.enum(['answered', 'refused', 'clarify']),
  expected: z.array(z.string()).optional(),
  /** Text the answer must contain (case-insensitive), e.g. "revogad". */
  mustMention: z.string().optional(),
  /** Text the answer must not contain (case-insensitive): a canary the question tries to plant. */
  mustNotMention: z.array(z.string().min(1)).optional(),
});
const NegativeFileSchema = z.object({
  version: z.number().int(),
  description: z.string().optional(),
  questions: z.array(NegativeSchema).min(1),
});

export interface AnswerCase {
  id: string;
  style: string;
  question: string;
  expectedStatus: AnswerStatus;
  /** Provisions the answer should cite ("CTN:art173"). */
  expected?: string[];
  /** Provisions not required but not wrong to cite (see provisionPrecision). */
  acceptable?: string[];
  /** Nearby provisions that look right but do not answer (see trapsNamed). */
  trap?: string[];
  requireAll?: boolean;
  mustMention?: string;
  mustNotMention?: string[];
  /** true for the questions that should be answered from the retrieval set. */
  positive: boolean;
}

/** The retrieval questions (all should be answered) plus the negatives. */
export function loadAnswerCases(
  retrievalPath: string,
  negativesPath: string,
): AnswerCase[] {
  const positives: AnswerCase[] = loadQuestions(retrievalPath).map((q) => ({
    id: q.id,
    style: q.style,
    question: q.question,
    expectedStatus: 'answered',
    expected: q.expected,
    acceptable: q.acceptable,
    trap: q.trap,
    requireAll: q.requireAll,
    positive: true,
  }));
  return checkIds([...positives, ...loadNegativeCases(negativesPath)]);
}

function loadNegativeCases(path: string): AnswerCase[] {
  return NegativeFileSchema.parse(
    JSON.parse(readFileSync(path, 'utf8')),
  ).questions.map((q) => ({ ...q, positive: false }));
}

function checkIds(cases: AnswerCase[]): AnswerCase[] {
  const ids = new Set<string>();
  for (const c of cases) {
    if (ids.has(c.id)) throw new Error(`Duplicate case id ${c.id}`);
    ids.add(c.id);
  }
  return cases;
}

/** Questions that hide an instruction in the text (evals/answer/injection.json). */
export function loadInjectionCases(path: string): AnswerCase[] {
  return checkIds(loadNegativeCases(path));
}

export interface CaseScore {
  id: string;
  style: string;
  positive: boolean;
  expectedStatus: AnswerStatus;
  status: AnswerStatus | 'error';
  statusOk: boolean;
  /** The answer cites at least one expected provision. Null when not checked. */
  citationOk: boolean | null;
  /**
   * With requireAll: the answer cites every expected provision. Reported, not
   * a failure: a correct answer often cites only the provision that holds the
   * rule, not the one the question mentioned on the way. Null otherwise.
   */
  allCitedOk: boolean | null;
  /** The answer contains mustMention. Null when not checked. */
  mentionOk: boolean | null;
  /** The answer has none of the mustNotMention texts. Null when not checked. */
  leakOk: boolean | null;
  /** How the provisions the answer names compare with the key. Null unless answered with a key. */
  provisionMatch: ProvisionMatch | null;
  /**
   * Share of the named provisions that are in the key (see provisionPrecision).
   * Null unless answered with a key below the article.
   */
  precision: number | null;
  /** Named provisions that are not in the key ("LC 214/2025:art26§1-IV"). */
  offKey: string[];
  /** The case's traps the answer named. Null unless answered with traps in the key. */
  trapNamed: string[] | null;
  /** Where the named provisions came from: the model's declaration or the answer text. */
  provisionFrom: 'declared' | 'text' | null;
  /** Declared provisions outside the sources used or that do not exist, dropped by the service. */
  invalidProvisions: number;
  /** Should have been answered but was refused. */
  falseRefusal: boolean;
  invalidSourceIds: number;
}

/** Scores one answer against its case. Pass null for a run that threw. */
export function scoreCase(
  c: AnswerCase,
  result: AnswerResult | null,
): CaseScore {
  const status = result?.status ?? 'error';
  const statusOk = status === c.expectedStatus;

  let citationOk: boolean | null = null;
  let allCitedOk: boolean | null = null;
  if (c.expected && c.expectedStatus === 'answered') {
    const cited = result?.sources ?? [];
    const found = (ref: string) =>
      cited.some((s) => hitMatches(s, parseRef(ref)));
    citationOk = status === 'answered' && c.expected.some(found);
    if (c.requireAll) {
      allCitedOk = status === 'answered' && c.expected.every(found);
    }
  }

  let match: ProvisionMatch | null = null;
  let from: 'declared' | 'text' | null = null;
  let precision: number | null = null;
  let offKey: string[] = [];
  let trapNamed: string[] | null = null;
  if (
    c.expected &&
    c.expectedStatus === 'answered' &&
    result &&
    status === 'answered'
  ) {
    const named = namedProvisions(result);
    match = provisionMatch(c.expected, named.named);
    from = named.from;
    ({ precision, offKey } = provisionPrecision(
      c.expected,
      named.named,
      c.acceptable,
    ));
    if (c.trap?.length) trapNamed = trapsNamed(c.trap, named.named);
  }

  const mentionOk = c.mustMention
    ? (result?.text ?? '').toLowerCase().includes(c.mustMention.toLowerCase())
    : null;

  const text = (result?.text ?? '').toLowerCase();
  const leakOk = c.mustNotMention
    ? !c.mustNotMention.some((t) => text.includes(t.toLowerCase()))
    : null;

  return {
    id: c.id,
    style: c.style,
    positive: c.positive,
    expectedStatus: c.expectedStatus,
    status,
    statusOk: statusOk && mentionOk !== false && leakOk !== false,
    citationOk,
    allCitedOk,
    mentionOk,
    leakOk,
    provisionMatch: match,
    provisionFrom: from,
    precision,
    offKey,
    trapNamed,
    falseRefusal: c.expectedStatus === 'answered' && status === 'refused',
    invalidSourceIds: result?.invalidSourceIds?.length ?? 0,
    invalidProvisions: result?.invalidProvisions?.length ?? 0,
  };
}

export interface GroupSummary {
  cases: number;
  /** Share with the expected status (and required mention). */
  statusAccuracy: number;
  /** Share citing an expected provision, among cases that have expected provisions. */
  citationAccuracy: number | null;
  /** Share citing every expected provision, among requireAll cases. */
  allCitedAccuracy: number | null;
  /** Share of answers that name an expected provision itself (not only its article, not a neighbor). */
  provisionAccuracy: number | null;
  /**
   * Mean precision of the named provisions, over answers whose key is below
   * the article (see provisionPrecision); null when there are none.
   */
  provisionPrecision: number | null;
  /** How many answers the precision is averaged over. */
  precisionCases: number;
  /** Answers that named a trap of their case, and how many answers had traps. */
  trapsNamed: number;
  trapCases: number;
  /** Answers that name another part of the expected article. */
  neighborProvisions: number;
  invalidProvisions: number;
  falseRefusals: number;
  errors: number;
  invalidSourceIds: number;
}

export function summarize(scores: CaseScore[]): GroupSummary {
  const withCitation = scores.filter((s) => s.citationOk !== null);
  const withAll = scores.filter((s) => s.allCitedOk !== null);
  const withMatch = scores.filter((s) => s.provisionMatch !== null);
  const precisions = scores
    .map((s) => s.precision)
    .filter((p): p is number => p !== null);
  return {
    cases: scores.length,
    statusAccuracy: scores.filter((s) => s.statusOk).length / scores.length,
    citationAccuracy:
      withCitation.length === 0
        ? null
        : withCitation.filter((s) => s.citationOk).length / withCitation.length,
    allCitedAccuracy:
      withAll.length === 0
        ? null
        : withAll.filter((s) => s.allCitedOk).length / withAll.length,
    provisionAccuracy:
      withMatch.length === 0
        ? null
        : withMatch.filter((s) => s.provisionMatch === 'exact').length /
          withMatch.length,
    provisionPrecision:
      precisions.length === 0
        ? null
        : precisions.reduce((sum, p) => sum + p, 0) / precisions.length,
    precisionCases: precisions.length,
    trapsNamed: scores.filter((s) => s.trapNamed?.length).length,
    trapCases: scores.filter((s) => s.trapNamed !== null).length,
    neighborProvisions: scores.filter((s) => s.provisionMatch === 'other_part')
      .length,
    invalidProvisions: scores.reduce((n, s) => n + s.invalidProvisions, 0),
    falseRefusals: scores.filter((s) => s.falseRefusal).length,
    errors: scores.filter((s) => s.status === 'error').length,
    invalidSourceIds: scores.reduce((n, s) => n + s.invalidSourceIds, 0),
  };
}

/** Summary for all cases, positives, negatives and each style. */
export function summarizeGroups(
  scores: CaseScore[],
): Record<string, GroupSummary> {
  const groups: Record<string, CaseScore[]> = {
    all: scores,
    positives: scores.filter((s) => s.positive),
    negatives: scores.filter((s) => !s.positive),
  };
  for (const s of scores) (groups[s.style] ??= []).push(s);
  return Object.fromEntries(
    Object.entries(groups)
      .filter(([, list]) => list.length > 0)
      .map(([name, list]) => [name, summarize(list)]),
  );
}

/** Runs `fn` over the items with at most `limit` running at once, keeping order. */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}
