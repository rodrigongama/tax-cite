import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TIMEOUT_MS,
  type CallRecord,
  type LlmGateway,
} from '../llm/llm-gateway.js';
import {
  ContractExtractor,
  EXTRACTION_TIMEOUT_MS,
} from './contract-extractor.js';
import { emptyExtraction, type ContractExtraction } from './contract-schema.js';
import type { PageText } from './pdf-text.js';

const record = (cost: number): CallRecord => ({
  timestamp: '2026-12-22T00:00:00.000Z',
  model: 'fake',
  status: 'ok',
  ms: 1000,
  promptChars: 0,
  inputTokens: 100,
  outputTokens: 10,
  reasoningTokens: 5,
  cost,
});

const pages: PageText[] = [
  {
    page: 1,
    method: 'text',
    confidence: null,
    text: 'CONTRATO Nº 131/2026. CONTRATANTE: MUNICÍPIO DE CASSILÂNDIA, CNPJ 20.622.890/0001-80.',
  },
  {
    page: 2,
    method: 'ocr',
    confidence: 88,
    text: 'CONTRATADA: EMPRESA LTDA, CNPJ 03.038.087/0001-84. Cassilândia, 18 de novembro de 2026.',
  },
];

const good: ContractExtraction = {
  ...emptyExtraction(),
  contractNumber: '131/2026',
  signatureDate: '2026-11-18',
  subject: 'Buffet',
  parties: [
    {
      name: 'Município de Cassilândia',
      taxId: '20622890000180',
      role: 'client',
    },
    { name: 'Empresa Ltda', taxId: '03038087000184', role: 'provider' },
  ],
};

/** A digit dropped, as the model did on c25. */
const misread: ContractExtraction = {
  ...good,
  parties: [{ ...good.parties[0], taxId: '2062289000180' }, good.parties[1]],
};

function fakeGateway(...answers: ContractExtraction[]) {
  const generateStructured = vi.fn();
  for (const [i, data] of answers.entries()) {
    generateStructured.mockResolvedValueOnce({
      data,
      attempts: 1,
      record: record(0.001 * (i + 1)),
    });
  }
  const gateway = {
    generateStructured,
    span: (_name: string, fn: () => unknown) => fn(),
  } as unknown as LlmGateway;
  return { gateway, generateStructured };
}

describe('ContractExtractor', () => {
  it('returns a clean extraction after one call', async () => {
    const { gateway, generateStructured } = fakeGateway(good);
    const result = await new ContractExtractor(gateway, 'fake').extract(pages);

    expect(result.data).toEqual(good);
    expect(result.warnings).toEqual([]);
    expect(result.parts).toEqual([
      { pages: [1, 2], attempts: 1, repaired: false, problems: [] },
    ]);
    expect(result.usage).toMatchObject({
      calls: 1,
      inputTokens: 100,
      cost: 0.001,
    });
    const prompt = generateStructured.mock.calls[0][1] as string;
    expect(prompt).toContain('The whole contract follows.');
    expect(prompt).toContain('--- página 2 (scanned, read by OCR) ---');
  });

  it('sends a failed check back once and keeps the correction', async () => {
    const { gateway, generateStructured } = fakeGateway(misread, good);
    const result = await new ContractExtractor(gateway, 'fake').extract(pages);

    expect(generateStructured).toHaveBeenCalledTimes(2);
    const repair = generateStructured.mock.calls[1][1] as string;
    expect(repair).toContain('2062289000180 is not a valid CNPJ or CPF');
    expect(repair).toContain('2062289000180 does not appear in the text');
    expect(result.data).toEqual(good);
    expect(result.parts[0].repaired).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.usage.calls).toBe(2);
    expect(result.usage.cost).toBeCloseTo(0.003);
    // A long contract takes longer than the gateway's default: both calls get more.
    for (const call of generateStructured.mock.calls) {
      expect(call[3]).toMatchObject({ timeoutMs: EXTRACTION_TIMEOUT_MS });
    }
    expect(EXTRACTION_TIMEOUT_MS).toBeGreaterThan(DEFAULT_TIMEOUT_MS);
  });

  it('keeps the first answer when the correction is no better, and warns', async () => {
    const worse = { ...misread, contractNumber: '999/2026' };
    const { gateway } = fakeGateway(misread, worse);
    const result = await new ContractExtractor(gateway, 'fake').extract(pages);

    expect(result.data).toEqual(misread);
    expect(result.warnings).toEqual([
      'Município de Cassilândia: 2062289000180 is not a valid CNPJ or CPF',
      'Município de Cassilândia: 2062289000180 does not appear in the text',
    ]);
  });

  it('reads a long contract in parts and merges them', async () => {
    const first = {
      ...emptyExtraction(),
      contractNumber: '131/2026',
      subject: 'Buffet',
      parties: [good.parties[0]],
    };
    const second = {
      ...emptyExtraction(),
      signatureDate: '2026-11-18',
      parties: [good.parties[1]],
    };
    const { gateway, generateStructured } = fakeGateway(first, second);
    const result = await new ContractExtractor(gateway, 'fake').extract(pages, {
      maxPartChars: 120,
    });

    expect(result.parts.map((p) => p.pages)).toEqual([
      [1, 1],
      [2, 2],
    ]);
    expect(result.parts.map((p) => p.data)).toEqual([first, second]);
    expect(generateStructured.mock.calls[1][1]).toContain(
      'This is part 2 of 2 (pages 2 to 2)',
    );
    expect(result.data).toEqual(good);
    expect(result.warnings).toEqual([]);
  });
});
