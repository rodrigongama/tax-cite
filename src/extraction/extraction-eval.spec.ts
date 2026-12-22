import { describe, expect, it } from 'vitest';
import { emptyExtraction, type ContractExtraction } from './contract-schema.js';
import {
  clausePath,
  sameClause,
  scoreCase,
  summarize,
} from './extraction-eval.js';

const base: ContractExtraction = {
  ...emptyExtraction(),
  contractNumber: '315/2026',
  signatureDate: '2026-10-30',
  parties: [
    { name: 'Tribunal', taxId: '21154554000113', role: 'client' },
    { name: 'BM Consultoria', taxId: '03038087000184', role: 'provider' },
  ],
  totalValue: { amount: 129750, currency: 'BRL' },
  withholdings: [
    { tax: 'ISS', rate: null },
    { tax: 'INSS', rate: 11 },
  ],
  taxClauses: [
    { topic: 'withholding', clause: '11.2' },
    { topic: 'invoice', clause: 'Cláusula Oitava, Parágrafo Segundo' },
  ],
};

describe('clause references', () => {
  it('reads ordinals, paragraphs and item numbers as a path', () => {
    expect(clausePath('Cláusula Oitava, Parágrafo Segundo')).toEqual([
      '8',
      '2',
    ]);
    expect(clausePath('oitava § 2º')).toEqual(['8', '2']);
    expect(clausePath('11.2 d')).toEqual(['11', '2', 'd']);
    expect(clausePath('Parágrafo único')).toEqual(['1']);
  });

  it('matches the same clause at another depth, not a sibling', () => {
    expect(sameClause('11.2', '11.2 d')).toBe(true);
    expect(sameClause('Oitava', 'Cláusula Oitava, Parágrafo Terceiro')).toBe(
      true,
    );
    expect(sameClause('11.2', '11.3')).toBe(false);
    expect(sameClause('11.2', '11.20')).toBe(false);
    expect(sameClause('', '11.2')).toBe(false);
  });
});

describe('scoreCase', () => {
  it('gives a perfect score to the key itself', () => {
    const report = summarize([scoreCase('c01', base, base)]);
    for (const m of Object.values(report.scalars)) expect(m.accuracy).toBe(1);
    for (const m of Object.values(report.lists)) {
      expect(m).toMatchObject({ exact: 1, precision: 1, recall: 1 });
    }
  });

  it('tells a missed value from an invented one', () => {
    const got: ContractExtraction = {
      ...base,
      contractNumber: null,
      monthlyValue: { amount: 10812.5, currency: 'BRL' },
      signatureDate: '2026-10-28',
    };
    const { scalars } = summarize([scoreCase('c01', base, got)]);
    expect(scalars.contractNumber).toMatchObject({ correct: 0, missed: 1 });
    expect(scalars.monthlyValue).toMatchObject({ correct: 0, invented: 1 });
    expect(scalars.signatureDate).toMatchObject({ correct: 0, different: 1 });
    expect(scalars.totalValue.correct).toBe(1);
  });

  it('ignores spaces and case in the contract number and cents in values', () => {
    const got: ContractExtraction = {
      ...base,
      contractNumber: ' 315 / 2026',
      totalValue: { amount: 129750.0, currency: 'BRL' },
    };
    const { scalars } = scoreCase('c01', base, got);
    expect(scalars.contractNumber.ok).toBe(true);
    expect(scalars.totalValue.ok).toBe(true);
  });

  it('scores lists as sets, with the rate apart from the tax', () => {
    const got: ContractExtraction = {
      ...base,
      parties: [base.parties[0]],
      withholdings: [
        { tax: 'ISS', rate: null },
        { tax: 'INSS', rate: null },
        { tax: 'IRRF', rate: null },
      ],
    };
    const { lists } = scoreCase('c01', base, got);
    expect(lists.parties).toEqual({
      correct: 1,
      found: 1,
      extra: [],
      missing: ['provider:03038087000184'],
    });
    expect(lists.withholdings.extra).toEqual(['IRRF']);
    expect(lists.withholdings.missing).toEqual([]);
    expect(lists.withholdingRates.missing).toEqual(['INSS:11']);
  });

  it('matches tax clauses by topic and clause, at any depth', () => {
    const got: ContractExtraction = {
      ...base,
      taxClauses: [
        { topic: 'withholding', clause: '11.2 d' },
        { topic: 'withholding', clause: '11.2 e' },
        { topic: 'invoice', clause: 'oitava §2' },
        { topic: 'tax_regularity', clause: '11.2' },
      ],
    };
    const { lists } = scoreCase('c01', base, got);
    expect(lists.taxClauses).toEqual({
      correct: 3,
      found: 2,
      extra: ['tax_regularity:11.2'],
      missing: [],
    });
    expect(lists.taxTopics.extra).toEqual(['tax_regularity']);
  });

  it('computes precision and recall over all cases', () => {
    const got: ContractExtraction = {
      ...base,
      withholdings: [{ tax: 'ISS', rate: null }],
    };
    const report = summarize([
      scoreCase('c01', base, base),
      scoreCase('c02', base, got),
    ]);
    expect(report.lists.withholdings).toMatchObject({
      exact: 1,
      cases: 2,
      precision: 1,
      recall: 3 / 4,
    });
  });
});
