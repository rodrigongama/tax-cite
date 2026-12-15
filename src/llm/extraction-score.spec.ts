import { readFileSync } from 'node:fs';
import {
  contractClauseSchema,
  type ContractClause,
} from './contract-clause.js';
import { scoreExtraction } from './extraction-score.js';

const expected: ContractClause = {
  parties: [
    { name: 'ACME Consultoria Ltda.', role: 'client' },
    { name: 'Beta Software S.A.', role: 'provider' },
  ],
  subject: 'billing system',
  monthlyValue: { amount: 12500, currency: 'BRL' },
  startDate: '2026-03-01',
  endDate: '2027-02-28',
  taxesWithheld: ['ISS', 'IRRF'],
};

describe('scoreExtraction', () => {
  it('scores 1 for the same answer', () => {
    expect(scoreExtraction(expected, expected)).toEqual({
      score: 1,
      pass: true,
      failed: [],
    });
  });

  it('ignores case, accents, punctuation, a leading article, order and the subject', () => {
    const actual: ContractClause = {
      ...expected,
      subject: 'something else entirely',
      parties: [
        { name: 'beta software sa', role: 'provider' },
        { name: 'A ACME  Consultoria LTDA', role: 'client' },
      ],
      taxesWithheld: ['irrf', 'iss'],
    };
    expect(scoreExtraction(actual, expected).pass).toBe(true);
  });

  it('names the wrong fields and gives partial credit', () => {
    const actual: ContractClause = {
      ...expected,
      monthlyValue: { amount: 1250, currency: 'BRL' },
      endDate: null,
    };
    const result = scoreExtraction(actual, expected);
    expect(result.failed).toEqual(['monthlyValue', 'endDate']);
    expect(result.pass).toBe(false);
    expect(result.score).toBeCloseTo(4 / 6);
  });

  it('catches an invented value where the answer is null', () => {
    const noValue = { ...expected, monthlyValue: null };
    const actual = { ...noValue, monthlyValue: { amount: 1, currency: 'BRL' } };
    expect(scoreExtraction(actual, noValue).failed).toEqual(['monthlyValue']);
    expect(scoreExtraction(noValue, noValue).pass).toBe(true);
  });

  it('catches the wrong role, even when both are present', () => {
    const swapped: ContractClause = {
      ...expected,
      parties: expected.parties.map((p) => ({ ...p, role: 'client' as const })),
    };
    expect(scoreExtraction(swapped, expected).failed).toEqual(['partyRoles']);
  });

  it('catches a role invented where none was stated', () => {
    const noRoles = {
      ...expected,
      parties: expected.parties.map((p) => ({ ...p, role: null })),
    };
    expect(scoreExtraction(expected, noRoles).failed).toEqual(['partyRoles']);
  });

  it('scores 0 when the output does not match the schema', () => {
    expect(scoreExtraction({ parties: 'x' }, expected)).toEqual({
      score: 0,
      pass: false,
      failed: ['schema'],
    });
  });
});

describe('evals/extraction/cases.json', () => {
  const cases = JSON.parse(
    readFileSync('evals/extraction/cases.json', 'utf8'),
  ) as Array<{
    description: string;
    vars: { contract: string; expected: unknown };
  }>;

  it('has 30 cases with unique descriptions', () => {
    expect(cases).toHaveLength(30);
    expect(new Set(cases.map((c) => c.description)).size).toBe(30);
  });

  it.each(cases.map((c) => [c.description, c] as const))(
    'answer is valid and scores 1 against itself: %s',
    (_name, testCase) => {
      const parsed = contractClauseSchema.parse(testCase.vars.expected);
      expect(scoreExtraction(parsed, parsed).pass).toBe(true);
      expect(testCase.vars.contract.length).toBeGreaterThan(50);
    },
  );

  it('covers cases where the right answer is null', () => {
    const answers = cases.map((c) => c.vars.expected as ContractClause);
    expect(answers.some((a) => a.monthlyValue === null)).toBe(true);
    expect(answers.some((a) => a.startDate === null)).toBe(true);
    expect(answers.some((a) => a.endDate === null)).toBe(true);
  });
});
