import { describe, expect, it } from 'vitest';
import { readManifest } from '../contracts/contract-sources.js';
import { readAnswerKey, type AnswerKeyCase } from './answer-key.js';
import { consistencyProblems } from './extraction-checks.js';

// Checks the hand-written answer key against the contract corpus, so a typo in
// a CNPJ or a date is caught before it makes the extractor look wrong.

const key = readAnswerKey();
const manifest = readManifest();
const done = key.cases.filter((c) => c.status === 'done');

/** Problems with a written case; empty when it is consistent. */
const problems = (c: AnswerKeyCase) => consistencyProblems(c.expected);

describe('extraction answer key', () => {
  it('has exactly one case per contract in the corpus', () => {
    expect(key.cases.map((c) => c.id).sort()).toEqual(
      manifest.contracts.map((c) => c.id).sort(),
    );
  });

  it('points each case to the PDF of its contract', () => {
    for (const c of key.cases) {
      const source = manifest.contracts.find((s) => s.id === c.id);
      expect(c.file).toBe(`data/contracts/${source?.file}`);
    }
  });

  it.each(done.map((c) => [c.id, c] as const))('%s is consistent', (_id, c) => {
    expect(problems(c)).toEqual([]);
  });

  it('catches the usual mistakes in a written case', () => {
    const bad: AnswerKeyCase = {
      id: 'cXX',
      file: 'x.pdf',
      status: 'done',
      notes: '',
      expected: {
        contractNumber: null,
        signatureDate: null,
        parties: [
          { name: 'Órgão', taxId: '21.154.554/0001-13', role: 'client' },
          { name: 'Empresa', taxId: '21154554000114', role: 'provider' },
        ],
        subject: 'Serviço',
        serviceLocations: [{ municipality: 'Belo Horizonte', uf: 'mg' }],
        totalValue: { amount: 0, currency: 'BRL' },
        monthlyValue: null,
        startDate: '2026-12-01',
        endDate: '2026-01-01',
        termMonths: null,
        withholdings: [
          { tax: 'INSS', rate: 11 },
          { tax: 'INSS', rate: 110 },
        ],
        taxClauses: [],
      },
    };
    expect(problems(bad)).toEqual([
      'Órgão: taxId must have no punctuation',
      'Empresa: 21154554000114 is not a valid CNPJ or CPF',
      'endDate before startDate',
      'a tax withheld twice',
      'INSS: rate 110 is not a percentage',
      'withholdings listed but no withholding clause',
      'Belo Horizonte: uf "mg"',
      'value 0 is not positive',
    ]);
  });
});
