import { describe, expect, it } from 'vitest';
import { emptyExtraction } from './contract-schema.js';
import { consistencyProblems, groundingProblems } from './extraction-checks.js';

const base = {
  ...emptyExtraction(),
  subject: 'Serviço',
  parties: [
    { name: 'Município', taxId: '20622890000180', role: 'client' as const },
    { name: 'Empresa', taxId: '03038087000184', role: 'provider' as const },
  ],
};

describe('consistencyProblems', () => {
  it('accepts a consistent extraction', () => {
    expect(consistencyProblems(base)).toEqual([]);
  });

  it('rejects dates that do not exist', () => {
    expect(
      consistencyProblems({ ...base, signatureDate: '2026-02-30' }),
    ).toEqual(['signatureDate 2026-02-30 is not a real date']);
  });

  it('asks for both parties only of a whole contract', () => {
    const onePart = { ...emptyExtraction(), parties: [] };
    expect(consistencyProblems(onePart)).toEqual([
      'no client',
      'no provider',
      'no subject',
    ]);
    expect(consistencyProblems(onePart, { whole: false })).toEqual([]);
  });
});

describe('groundingProblems', () => {
  const text =
    'CONTRATO Nº 131/2026. O MUNICÍPIO, CNPJ 20.622.890/0001-80, e a EMPRESA, CNPJ nº 03.038.087/0001-84';

  it('finds numbers written with punctuation', () => {
    expect(
      groundingProblems({ ...base, contractNumber: '131/2026' }, text),
    ).toEqual([]);
  });

  it('finds an alphanumeric CNPJ written with punctuation', () => {
    expect(
      groundingProblems(
        {
          ...base,
          contractNumber: null,
          parties: [
            { name: 'Empresa', taxId: '12ABC34501DE35', role: 'provider' },
          ],
        },
        'a EMPRESA, CNPJ 12.ABC.345/01DE-35',
      ),
    ).toEqual([]);
  });

  it('flags a tax id or contract number missing from the text', () => {
    expect(
      groundingProblems(
        {
          ...base,
          contractNumber: '132/2026',
          parties: [
            { name: 'Município', taxId: '2062289000180', role: 'client' },
          ],
        },
        text.replace('20.622.890/0001-80', ''),
      ),
    ).toEqual([
      'Município: 2062289000180 does not appear in the text',
      'contract number "132/2026" does not appear in the text',
    ]);
  });
});
