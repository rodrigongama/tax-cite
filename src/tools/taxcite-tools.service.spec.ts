import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { Client } from '../auth/client.js';
import type { AnswerService } from '../answer/answer.service.js';
import type { PncpClient } from '../contracts/pncp-client.js';
import type { DocumentsService } from '../documents/documents.service.js';
import type { ContractExtractor } from '../extraction/contract-extractor.js';
import type { RetrievalService } from '../retrieval/retrieval.service.js';
import type { ReviewsService } from '../review/reviews.service.js';
import type { CnpjLookup } from './cnpj-lookup.js';
import { TaxCiteTools } from './taxcite-tools.service.js';
import { ToolError } from './tool-error.js';

const DOC = '6f1c1c9e-3b1e-4a4e-9f6e-2d1a9d0c0b11';
const FIRM: Client = {
  keyId: 'firm',
  name: 'Firm',
  scopes: ['legislation:read', 'answer', 'extract', 'documents:upload'],
  consentBy: 'Ana',
  consentAt: new Date(),
};
const READER: Client = {
  ...FIRM,
  keyId: 'reader',
  scopes: ['legislation:read'],
};

function tools(overrides: { open?: unknown; pncp?: Partial<PncpClient> } = {}) {
  const release = vi.fn(async () => {});
  const documents = {
    open:
      overrides.open ??
      vi.fn(async () => ({
        bytes: new TextEncoder().encode('not xml'),
        release,
      })),
  };
  const reviews = {
    start: vi.fn(async () => ({ id: 'r1', stage: 'reading' })),
    get: vi.fn(async () => {
      throw new Error('not found');
    }),
  };
  const answer = vi.fn(async () => ({
    status: 'answered',
    text: 'ok',
    sources: [],
    provisions: [],
  }));
  const service = new TaxCiteTools(
    {} as RetrievalService,
    { answer } as unknown as AnswerService,
    {} as ContractExtractor,
    documents as unknown as DocumentsService,
    {} as CnpjLookup,
    (overrides.pncp ?? {}) as PncpClient,
    () => ({ recognize: vi.fn(), close: vi.fn(async () => {}) }),
    reviews as unknown as ReviewsService,
  );
  return { service, release, documents, answer, reviews };
}

describe('TaxCiteTools', () => {
  it('checks the scope before running a tool', async () => {
    const { service, answer } = tools();
    await expect(
      service.answerTaxQuestion({ question: 'O que é tributo?' }, READER),
    ).rejects.toThrow(ForbiddenException);
    expect(answer).not.toHaveBeenCalled();
    await expect(
      service.answerTaxQuestion({ question: 'O que é tributo?' }, null),
    ).resolves.toMatchObject({
      status: 'answered',
      reviewNote: expect.any(String),
    });
  });

  it('takes exactly one of documentId and pncpId', async () => {
    const { service } = tools();
    await expect(service.extractContract({}, FIRM)).rejects.toThrow(
      'exactly one',
    );
    await expect(
      service.extractContract(
        { documentId: DOC, pncpId: '21154554000113-2-000766/2026' },
        FIRM,
      ),
    ).rejects.toThrow('exactly one');
  });

  it('refuses a malformed PNCP control number and a file that is not a PDF', async () => {
    const pncp = {
      listFiles: vi.fn(async () => [
        { tipoDocumentoNome: 'Contrato', url: 'http://pncp/f' },
      ]),
      download: vi.fn(async () => new TextEncoder().encode('<html>').buffer),
    } as unknown as PncpClient;
    const { service } = tools({ pncp });
    await expect(
      service.extractContract({ pncpId: '123' }, null),
    ).rejects.toThrow(ToolError);
    await expect(
      service.extractContract({ pncpId: '21154554000113-2-000766/2026' }, null),
    ).rejects.toThrow('is not a PDF');
  });

  it('tells a caller without a key that documents need one', async () => {
    const { service, documents } = tools();
    await expect(service.readNfse({ documentId: DOC }, null)).rejects.toThrow(
      'need an API key',
    );
    expect(documents.open).not.toHaveBeenCalled();
  });

  it('releases the document even when reading it fails', async () => {
    const { service, release, documents } = tools();
    await expect(service.readNfse({ documentId: DOC }, FIRM)).rejects.toThrow(
      'is not an NFS-e',
    );
    expect(documents.open).toHaveBeenCalledWith(DOC, 'firm', 'nfse');
    expect(release).toHaveBeenCalledOnce();

    const broken = tools({
      open: vi.fn(async () => ({
        bytes: new TextEncoder().encode('%PDF-broken'),
        release,
      })),
    });
    release.mockClear();
    await expect(
      broken.service.extractContract({ documentId: DOC }, FIRM),
    ).rejects.toThrow();
    expect(release).toHaveBeenCalledOnce();
  });

  it('starts a review and hides one the key does not own', async () => {
    const { service, reviews } = tools();
    await expect(
      service.startContractReview({ pncpId: 'x' }, READER),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.startContractReview({ pncpId: 'x' }, null),
    ).resolves.toMatchObject({ reviewId: 'r1', stage: 'reading' });
    expect(reviews.start).toHaveBeenCalledWith({ pncpId: 'x' }, null);
    await expect(
      service.getContractReview(
        { reviewId: '00000000-0000-4000-8000-000000000000' },
        null,
      ),
    ).rejects.toThrow(ToolError);
  });
});
