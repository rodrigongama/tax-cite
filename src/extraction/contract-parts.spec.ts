import { describe, expect, it } from 'vitest';
import {
  mergeExtractions,
  pageHeader,
  splitIntoParts,
} from './contract-parts.js';
import { emptyExtraction, type ContractExtraction } from './contract-schema.js';
import type { PageText } from './pdf-text.js';

const page = (n: number, text: string, method: 'text' | 'ocr' = 'text') =>
  ({ page: n, method, text, confidence: null }) satisfies PageText;

const part = (fields: Partial<ContractExtraction>): ContractExtraction => ({
  ...emptyExtraction(),
  ...fields,
});

describe('splitIntoParts', () => {
  it('keeps short contracts whole and marks scanned pages', () => {
    const parts = splitIntoParts(
      [page(1, 'CONTRATO'), page(2, 'Assinaturas', 'ocr')],
      1000,
    );
    expect(parts).toEqual([
      {
        pages: [1, 2],
        text: '--- página 1 ---\nCONTRATO\n\n--- página 2 (scanned, read by OCR) ---\nAssinaturas',
      },
    ]);
  });

  it('groups whole pages under the limit and never cuts a page', () => {
    const pages = [1, 2, 3, 4].map((n) => page(n, 'x'.repeat(40)));
    const size = pageHeader(pages[0]).length + 1 + 40 + 2;
    expect(splitIntoParts(pages, size * 2).map((p) => p.pages)).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(splitIntoParts(pages, 10).map((p) => p.pages)).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 4],
    ]);
  });
});

describe('mergeExtractions', () => {
  const client = {
    name: 'Estado',
    taxId: '21154554000113',
    role: 'client' as const,
  };
  const provider = {
    name: 'Empresa Ltda',
    taxId: '03038087000184',
    role: 'provider' as const,
  };

  it('takes the first stated value, and the last signature date', () => {
    const { data, conflicts } = mergeExtractions([
      part({
        contractNumber: '12/2026',
        signatureDate: '2026-03-26',
        subject: 'Manutenção',
      }),
      part({ signatureDate: '2026-11-25', subject: 'Outra coisa' }),
    ]);
    expect(data.contractNumber).toBe('12/2026');
    expect(data.signatureDate).toBe('2026-11-25');
    expect(data.subject).toBe('Manutenção');
    expect(conflicts).toEqual([
      {
        field: 'signatureDate',
        values: ['"2026-03-26"', '"2026-11-25"'],
        kept: '"2026-11-25"',
      },
    ]);
  });

  it('reports parts that disagree on a value', () => {
    const { data, conflicts } = mergeExtractions([
      part({ totalValue: { amount: 50840, currency: 'BRL' } }),
      part({ totalValue: { amount: 74400, currency: 'BRL' } }),
    ]);
    expect(data.totalValue).toEqual({ amount: 50840, currency: 'BRL' });
    expect(conflicts.map((c) => c.field)).toEqual(['totalValue']);
  });

  it('keeps one entry per party, dropping a role named without its tax id', () => {
    const { data } = mergeExtractions([
      part({ parties: [client, provider] }),
      part({
        parties: [
          { name: 'CONTRATANTE', taxId: null, role: 'client' },
          { ...provider, role: null },
        ],
      }),
    ]);
    expect(data.parties).toEqual([client, provider]);
  });

  it('keeps a party without a tax id when nobody else has its role', () => {
    const witness = {
      name: 'Fundação',
      taxId: null,
      role: 'intervening' as const,
    };
    const { data } = mergeExtractions([
      part({ parties: [client] }),
      part({ parties: [witness] }),
    ]);
    expect(data.parties).toEqual([client, witness]);
  });

  it('joins lists without repeats, preferring a stated rate', () => {
    const { data } = mergeExtractions([
      part({
        withholdings: [{ tax: 'ISS', rate: null }],
        taxClauses: [{ topic: 'withholding', clause: '7.21' }],
        serviceLocations: [{ municipality: 'Vitória', uf: 'ES' }],
      }),
      part({
        withholdings: [
          { tax: 'INSS', rate: 11 },
          { tax: 'ISS', rate: 5 },
        ],
        taxClauses: [
          { topic: 'withholding', clause: '7.21' },
          { topic: 'invoice', clause: '7.9' },
        ],
        serviceLocations: [{ municipality: 'VITORIA', uf: 'ES' }],
      }),
    ]);
    expect(data.withholdings).toEqual([
      { tax: 'ISS', rate: 5 },
      { tax: 'INSS', rate: 11 },
    ]);
    expect(data.taxClauses).toEqual([
      { topic: 'withholding', clause: '7.21' },
      { topic: 'invoice', clause: '7.9' },
    ]);
    expect(data.serviceLocations).toEqual([
      { municipality: 'Vitória', uf: 'ES' },
    ]);
  });
});
