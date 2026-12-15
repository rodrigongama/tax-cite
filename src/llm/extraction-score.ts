import {
  contractClauseSchema,
  type ContractClause,
} from './contract-clause.js';

export type ExtractionScore = {
  /** Share of checked fields that are right (0 to 1). */
  score: number;
  /** True only when every checked field is right. */
  pass: boolean;
  /** Names of the fields that are wrong. */
  failed: string[];
};

const CHECKED_FIELDS = [
  'partyNames',
  'partyRoles',
  'monthlyValue',
  'startDate',
  'endDate',
  'taxesWithheld',
] as const;

/**
 * Lowercase, no accents, no punctuation, no leading article:
 * "A Beta Software S.A." == "beta software sa" == "betasoftwaresa".
 */
function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^(a|o|as|os)\s+/, '')
    .replace(/\s/g, '');
}

function sameSet(a: string[], b: string[]): boolean {
  const left = [...a].sort();
  const right = [...b].sort();
  return left.length === right.length && left.every((v, i) => v === right[i]);
}

/**
 * Compares an extraction with the hand-written answer, field by field.
 * `subject` is free text, so it is not checked. Each party must have the right
 * role (client, provider, ...) or null. A value that does not match the schema
 * scores zero.
 */
export function scoreExtraction(
  actual: unknown,
  expected: ContractClause,
): ExtractionScore {
  const parsed = contractClauseSchema.safeParse(actual);
  if (!parsed.success) {
    return { score: 0, pass: false, failed: ['schema'] };
  }
  const got = parsed.data;

  const roleMarks = (clause: ContractClause) =>
    clause.parties.map((p) => `${normalize(p.name)}:${p.role ?? 'none'}`);

  const ok: Record<(typeof CHECKED_FIELDS)[number], boolean> = {
    partyNames: sameSet(
      got.parties.map((p) => normalize(p.name)),
      expected.parties.map((p) => normalize(p.name)),
    ),
    partyRoles: sameSet(roleMarks(got), roleMarks(expected)),
    monthlyValue:
      got.monthlyValue === null || expected.monthlyValue === null
        ? got.monthlyValue === expected.monthlyValue
        : got.monthlyValue.amount === expected.monthlyValue.amount &&
          got.monthlyValue.currency.toUpperCase() ===
            expected.monthlyValue.currency.toUpperCase(),
    startDate: got.startDate === expected.startDate,
    endDate: got.endDate === expected.endDate,
    taxesWithheld: sameSet(
      got.taxesWithheld.map((t) => t.toUpperCase().trim()),
      expected.taxesWithheld.map((t) => t.toUpperCase().trim()),
    ),
  };

  const failed = CHECKED_FIELDS.filter((field) => !ok[field]);
  return {
    score: (CHECKED_FIELDS.length - failed.length) / CHECKED_FIELDS.length,
    pass: failed.length === 0,
    failed: [...failed],
  };
}
