import type { ContractExtraction } from './contract-schema.js';

/**
 * Field-by-field accuracy of the extractor against the answer key.
 *
 * Single values are right or wrong, and a wrong one is split into missed (the
 * key has a value, the extractor gave null), invented (the key is null, the
 * extractor gave a value) and different. Lists are scored as sets: precision,
 * recall and the cases where the whole list matches. `subject` is free text and
 * is not scored.
 */

export const SCALAR_FIELDS = [
  'contractNumber',
  'signatureDate',
  'totalValue',
  'monthlyValue',
  'startDate',
  'endDate',
  'termMonths',
] as const;
export type ScalarField = (typeof SCALAR_FIELDS)[number];

export const LIST_FIELDS = [
  'parties',
  'serviceLocations',
  'withholdings',
  'withholdingRates',
  'taxTopics',
  'taxClauses',
] as const;
export type ListField = (typeof LIST_FIELDS)[number];

/** Lowercase, no accents, words separated by single spaces. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const scalarValue: Record<
  ScalarField,
  (e: ContractExtraction) => string | number | null
> = {
  contractNumber: (e) =>
    e.contractNumber === null
      ? null
      : e.contractNumber.replace(/\s+/g, '').toUpperCase(),
  signatureDate: (e) => e.signatureDate,
  // In cents, so 129750 and 129750.0 are the same value.
  totalValue: (e) =>
    e.totalValue === null ? null : Math.round(e.totalValue.amount * 100),
  monthlyValue: (e) =>
    e.monthlyValue === null ? null : Math.round(e.monthlyValue.amount * 100),
  startDate: (e) => e.startDate,
  endDate: (e) => e.endDate,
  termMonths: (e) => e.termMonths,
};

const ORDINALS: Record<string, string> = {
  primeiro: '1',
  primeira: '1',
  unico: '1',
  unica: '1',
  segundo: '2',
  segunda: '2',
  terceiro: '3',
  terceira: '3',
  quarto: '4',
  quarta: '4',
  quinto: '5',
  quinta: '5',
  sexto: '6',
  sexta: '6',
  setimo: '7',
  setima: '7',
  oitavo: '8',
  oitava: '8',
  nono: '9',
  nona: '9',
  decimo: '10',
  decima: '10',
};
const CLAUSE_FILLERS = new Set([
  'clausula',
  'item',
  'subitem',
  'paragrafo',
  'subclausula',
  'inciso',
  'alinea',
  'cl',
  'o',
  'a',
  'da',
  'do',
  'de',
]);

/**
 * A clause reference as a path: "Cláusula Oitava, Parágrafo Segundo" and
 * "oitava §2" both give ["8", "2"]; "11.2 d" gives ["11", "2", "d"].
 * "Décima Primeira" gives ["10", "1"], which is consistent on both sides.
 */
export function clausePath(clause: string): string[] {
  return normalizeText(clause.replace(/§/g, ' paragrafo '))
    .split(' ')
    .filter((w) => w && !CLAUSE_FILLERS.has(w))
    .map((w) => ORDINALS[w] ?? w);
}

/**
 * Two references to the same clause, or one inside the other: "11.2" matches
 * "11.2 d" and "Oitava" matches "Oitava, Parágrafo Terceiro". The key and the
 * extractor often cite the same text at different depths; a reference to a
 * different clause ("11.2" and "11.3") does not match.
 */
export function sameClause(a: string, b: string): boolean {
  const pa = clausePath(a);
  const pb = clausePath(b);
  if (pa.length === 0 || pb.length === 0) return false;
  const n = Math.min(pa.length, pb.length);
  return pa.slice(0, n).every((part, i) => part === pb[i]);
}

interface ListItem {
  key: string;
  /** Tax clauses match by topic and by clause at any depth, not by key. */
  clause?: { topic: string; ref: string };
}

const plain = (key: string): ListItem => ({ key });

const listItems: Record<ListField, (e: ContractExtraction) => ListItem[]> = {
  // Role and CNPJ/CPF; the normalized name only when there is no tax id.
  parties: (e) =>
    e.parties.map((p) =>
      plain(`${p.role}:${p.taxId ?? `name:${normalizeText(p.name)}`}`),
    ),
  serviceLocations: (e) =>
    e.serviceLocations.map((l) =>
      plain(`${normalizeText(l.municipality)}/${l.uf.toUpperCase()}`),
    ),
  withholdings: (e) => e.withholdings.map((w) => plain(w.tax)),
  withholdingRates: (e) =>
    e.withholdings.map((w) => plain(`${w.tax}:${w.rate ?? 'none'}`)),
  taxTopics: (e) => [...new Set(e.taxClauses.map((t) => t.topic))].map(plain),
  taxClauses: (e) =>
    e.taxClauses.map((t) => ({
      key: `${t.topic}:${t.clause ?? ''}`,
      clause: { topic: t.topic, ref: t.clause ?? '' },
    })),
};

function dedupe(items: ListItem[]): ListItem[] {
  const seen = new Set<string>();
  return items.filter((i) => !seen.has(i.key) && seen.add(i.key));
}

const isMatch = (a: ListItem, b: ListItem) =>
  a.clause && b.clause
    ? a.clause.topic === b.clause.topic &&
      sameClause(a.clause.ref, b.clause.ref)
    : a.key === b.key;

export interface ScalarResult {
  expected: string | number | null;
  got: string | number | null;
  ok: boolean;
}

export interface ListResult {
  /** Items of the extractor that match one in the key. */
  correct: number;
  /** Items of the extractor that match none in the key. */
  extra: string[];
  /** Items of the key that an item of the extractor matches. */
  found: number;
  /** Items of the key that no item of the extractor matches. */
  missing: string[];
}

export interface CaseScore {
  id: string;
  scalars: Record<ScalarField, ScalarResult>;
  lists: Record<ListField, ListResult>;
}

export function scoreCase(
  id: string,
  expected: ContractExtraction,
  got: ContractExtraction,
): CaseScore {
  const scalars = Object.fromEntries(
    SCALAR_FIELDS.map((field) => {
      const e = scalarValue[field](expected);
      const g = scalarValue[field](got);
      return [field, { expected: e, got: g, ok: e === g }];
    }),
  ) as Record<ScalarField, ScalarResult>;
  const lists = Object.fromEntries(
    LIST_FIELDS.map((field) => {
      const want = dedupe(listItems[field](expected));
      const have = dedupe(listItems[field](got));
      const extra = have.filter((h) => !want.some((w) => isMatch(h, w)));
      const missing = want.filter((w) => !have.some((h) => isMatch(w, h)));
      return [
        field,
        {
          correct: have.length - extra.length,
          found: want.length - missing.length,
          extra: extra.map((i) => i.key),
          missing: missing.map((i) => i.key),
        },
      ];
    }),
  ) as Record<ListField, ListResult>;
  return { id, scalars, lists };
}

export interface ScalarMetrics {
  correct: number;
  cases: number;
  accuracy: number;
  missed: number;
  invented: number;
  different: number;
}

export interface ListMetrics {
  /** Cases where the whole list matches the key. */
  exact: number;
  cases: number;
  precision: number;
  recall: number;
  f1: number;
}

export interface ExtractionEvalReport {
  cases: number;
  scalars: Record<ScalarField, ScalarMetrics>;
  lists: Record<ListField, ListMetrics>;
}

export function summarize(scores: CaseScore[]): ExtractionEvalReport {
  const n = scores.length;
  const ratio = (a: number, b: number) => (b === 0 ? 1 : a / b);
  const scalars = Object.fromEntries(
    SCALAR_FIELDS.map((field) => {
      const results = scores.map((s) => s.scalars[field]);
      const correct = results.filter((r) => r.ok).length;
      const missed = results.filter(
        (r) => r.expected !== null && r.got === null,
      ).length;
      const invented = results.filter(
        (r) => r.expected === null && r.got !== null,
      ).length;
      return [
        field,
        {
          correct,
          cases: n,
          accuracy: ratio(correct, n),
          missed,
          invented,
          different: n - correct - missed - invented,
        },
      ];
    }),
  ) as Record<ScalarField, ScalarMetrics>;
  const lists = Object.fromEntries(
    LIST_FIELDS.map((field) => {
      const results = scores.map((s) => s.lists[field]);
      const correct = results.reduce((t, r) => t + r.correct, 0);
      const extra = results.reduce((t, r) => t + r.extra.length, 0);
      const missing = results.reduce((t, r) => t + r.missing.length, 0);
      const found = results.reduce((t, r) => t + r.found, 0);
      const precision = ratio(correct, correct + extra);
      const recall = ratio(found, found + missing);
      const f1 =
        precision + recall === 0
          ? 0
          : (2 * precision * recall) / (precision + recall);
      return [
        field,
        {
          exact: results.filter(
            (r) => r.extra.length === 0 && r.missing.length === 0,
          ).length,
          cases: n,
          precision,
          recall,
          f1,
        },
      ];
    }),
  ) as Record<ListField, ListMetrics>;
  return { cases: n, scalars, lists };
}
