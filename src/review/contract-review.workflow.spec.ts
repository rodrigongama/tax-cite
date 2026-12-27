import { PGlite } from '@electric-sql/pglite';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { vector } from '@electric-sql/pglite-pgvector';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  ManualWorkflowClock,
  WorkflowStorage,
  WorkflowWorker,
  WorkflowsModule,
} from '@nestjs/workflows';
import { fromDrizzle, PostgresWorkflowStore } from '@nestjs/workflows/postgres';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { Client } from '../auth/client.js';
import type { AnswerResult, AnswerService } from '../answer/answer.service.js';
import type { Database } from '../db/database.js';
import { apiKey, contractReview } from '../db/schema.js';
import { DocumentsService } from '../documents/documents.service.js';
import type { ContractExtractor } from '../extraction/contract-extractor.js';
import type { ContractExtraction } from '../extraction/contract-schema.js';
import { RunBudgetExceededError } from '../llm/errors.js';
import { LlmGateway } from '../llm/llm-gateway.js';
import { ToolError } from '../tools/tool-error.js';
import { ContractReviewWorkflow } from './contract-review.workflow.js';
import { ReviewPipeline } from './review-pipeline.service.js';
import { ReviewRecords } from './review-records.service.js';
import type { ReviewDraft } from './review-types.js';
import { ReviewsService } from './reviews.service.js';

const EXTRACTION: ContractExtraction = {
  contractNumber: '12/2026',
  signatureDate: '2026-03-01',
  parties: [
    { name: 'Município de Exemplo', taxId: null, role: 'client' },
    { name: 'Serviços Ltda', taxId: null, role: 'provider' },
  ],
  subject: 'Limpeza predial',
  serviceLocations: [{ municipality: 'Belo Horizonte', uf: 'MG' }],
  totalValue: { amount: 120000, currency: 'BRL' },
  monthlyValue: null,
  startDate: '2026-03-01',
  endDate: '2027-02-28',
  termMonths: 12,
  withholdings: [
    { tax: 'ISS', rate: 5 },
    { tax: 'CBS', rate: null },
  ],
  taxClauses: [
    { topic: 'tax_change_rebalance', clause: '12.1' },
    { topic: 'withholding', clause: '8' },
  ],
};

const FIRM: Client = {
  keyId: 'firm',
  name: 'Firm',
  scopes: ['legislation:read', 'answer', 'extract', 'documents:upload'],
  consentBy: 'Ana',
  consentAt: new Date(),
};

function answered(question: string): AnswerResult {
  return {
    status: 'answered',
    text: `Resposta para: ${question}`,
    sources: [
      {
        id: 'S1',
        citation: 'LC 214/2025, art. 26',
        norm: 'LC 214/2025',
        provisionKey: 'art26',
        cited: false,
        wholeArticle: true,
        content: '',
      },
    ],
    citations: [],
    provisions: [
      { raw: 'LC 214/2025, art. 26', norm: 'LC 214/2025', key: 'art26' },
    ],
  };
}

describe('ContractReviewWorkflow', () => {
  const pglite = new PGlite({ extensions: { vector, unaccent } });
  const db = drizzle({ client: pglite }) as unknown as Database;
  const clock = new ManualWorkflowClock(Date.parse('2026-12-01T12:00:00Z'));
  const answer = vi.fn(async (q: string) => answered(q));
  const release = vi.fn(async () => {});
  const documents = {
    open: vi.fn(async () => ({ bytes: new Uint8Array(), release })),
    list: vi.fn(async () => [
      { id: 'doc-1', kind: 'contract' },
      { id: 'xml-1', kind: 'nfse' },
    ]),
  };
  const pipeline = new ReviewPipeline(
    new LlmGateway({}, { recordCall: async () => {} }),
    {} as ContractExtractor,
    { answer } as unknown as AnswerService,
    documents as unknown as DocumentsService,
    {} as never,
    () => ({}) as never,
    'fake',
  );
  let moduleRef: TestingModule;
  let reviews: ReviewsService;
  let worker: WorkflowWorker;

  const drain = async () => {
    for (let i = 0; i < 5; i++) {
      await worker.drain();
      clock.advance('10m');
    }
    await worker.drain();
  };
  const row = async (id: string) => (await new ReviewRecords(db).get(id))!;

  beforeAll(async () => {
    await migrate(drizzle({ client: pglite }), {
      migrationsFolder: './drizzle',
    });
    await db.insert(apiKey).values([
      { id: 'firm', name: 'Firm', hash: 'x', scopes: [] },
      { id: 'other', name: 'Other', hash: 'y', scopes: [] },
    ]);
    moduleRef = await Test.createTestingModule({
      imports: [WorkflowsModule.forRoot({ worker: false, clock })],
      providers: [
        {
          provide: PostgresWorkflowStore,
          inject: [WorkflowStorage],
          useFactory: (storage: WorkflowStorage) =>
            new PostgresWorkflowStore(
              { executor: fromDrizzle(db), migrate: false },
              storage,
            ),
        },
        { provide: ReviewPipeline, useValue: pipeline },
        { provide: ReviewRecords, useValue: new ReviewRecords(db) },
        { provide: DocumentsService, useValue: documents },
        ContractReviewWorkflow,
        ReviewsService,
      ],
    }).compile();
    await moduleRef.init();
    reviews = moduleRef.get(ReviewsService);
    worker = moduleRef.get(WorkflowWorker);
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    answer.mockClear();
    answer.mockImplementation(async (q: string) => answered(q));
    release.mockClear();
    await db.delete(contractReview);
    vi.spyOn(pipeline, 'readContract').mockResolvedValue({
      value: { pages: 4, ocrPages: 1, extraction: EXTRACTION, warnings: [] },
      spent: { cost: 0.002, calls: 2 },
    });
    vi.spyOn(pipeline, 'plan').mockResolvedValue({
      value: {
        points: [
          { id: 'withholding-iss', question: null },
          { id: 'withholding-cbs', question: 'Quem recolhe a CBS?' },
          { id: 'tax_change_rebalance', question: 'Como reequilibrar?' },
        ],
        extra: [],
      },
      spent: { cost: 0.001, calls: 1 },
    });
  });

  it('drafts the points, waits for the person and writes the report', async () => {
    const started = await reviews.start({ documentId: 'doc-1' }, FIRM);
    expect(started.stage).toBe('reading');
    await drain();

    const review = await reviews.get(started.id, FIRM);
    expect(review.stage).toBe('awaiting_review');
    const draft = review.draft!;
    expect(draft.points.map((p) => [p.id, p.status])).toEqual([
      ['withholding-iss', 'out_of_scope'],
      ['withholding-cbs', 'answered'],
      ['tax_change_rebalance', 'answered'],
      ['service_location', 'answered'],
    ]);
    // The planner skipped this point: its default question was asked.
    expect(draft.points[3].question).toContain('local da operação');
    expect(draft.points[1].provisionKeys).toEqual(['LC 214/2025:art26']);
    expect(draft.contract.number).toBe('12/2026');
    expect(review.spent).toEqual({ cost: 0.003, calls: 3 });
    expect(release).toHaveBeenCalledTimes(1);

    const decided = await reviews.decide(
      started.id,
      {
        reviewer: 'Ana Souza',
        decisions: [
          { pointId: 'withholding-iss', decision: 'discard' },
          { pointId: 'withholding-cbs', decision: 'approve' },
          {
            pointId: 'tax_change_rebalance',
            decision: 'edit',
            text: 'Texto revisado.',
          },
          { pointId: 'service_location', decision: 'approve' },
        ],
      },
      FIRM,
    );
    expect(decided.stage).toBe('finishing');
    await drain();

    const done = await reviews.get(started.id, FIRM);
    expect(done.stage).toBe('done');
    expect(done.report!.reviewer).toBe('Ana Souza');
    expect(done.report!.discarded).toBe(1);
    expect(done.report!.points.map((p) => [p.id, p.edited])).toEqual([
      ['withholding-cbs', false],
      ['tax_change_rebalance', true],
      ['service_location', false],
    ]);
    expect(done.report!.markdown).toContain('Texto revisado.');
    expect(done.report!.markdown).toContain('Revisado por Ana Souza');
  });

  it('shows a review only to the key that started it', async () => {
    const started = await reviews.start({ documentId: 'doc-1' }, FIRM);
    const other = { ...FIRM, keyId: 'other' };
    await expect(reviews.get(started.id, other)).rejects.toThrow(
      NotFoundException,
    );
    await expect(reviews.get(started.id, null)).rejects.toThrow(
      NotFoundException,
    );
    // Not listed, not decidable: another key cannot approve this draft either.
    expect(await reviews.list(other)).toEqual([]);
    await drain();
    await expect(
      reviews.decide(
        started.id,
        { reviewer: 'Outra pessoa', decisions: [] },
        other,
      ),
    ).rejects.toThrow(NotFoundException);
    expect((await reviews.get(started.id, FIRM)).stage).toBe('awaiting_review');
  });

  it('checks the source before starting', async () => {
    await expect(reviews.start({}, FIRM)).rejects.toThrow(ToolError);
    await expect(reviews.start({ documentId: 'doc-1' }, null)).rejects.toThrow(
      'need an API key',
    );
    await expect(reviews.start({ documentId: 'xml-1' }, FIRM)).rejects.toThrow(
      'only contracts',
    );
    await expect(reviews.start({ documentId: 'nope' }, FIRM)).rejects.toThrow(
      'was not found',
    );
    await expect(reviews.start({ pncpId: 'abc' }, null)).rejects.toThrow(
      ToolError,
    );
  });

  it('takes one complete decision, only while the draft waits', async () => {
    const started = await reviews.start({ documentId: 'doc-1' }, FIRM);
    const all = (decision: string) => ({
      reviewer: 'Ana Souza',
      decisions: [
        'withholding-iss',
        'withholding-cbs',
        'tax_change_rebalance',
        'service_location',
      ].map((pointId) => ({ pointId, decision })),
    });
    await expect(
      reviews.decide(started.id, all('approve'), FIRM),
    ).rejects.toThrow(ConflictException);
    await drain();

    await expect(
      reviews.decide(
        started.id,
        {
          reviewer: 'Ana',
          decisions: [{ pointId: 'withholding-iss', decision: 'approve' }],
        },
        FIRM,
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(
      reviews.decide(started.id, { reviewer: 'Ana' }, FIRM),
    ).rejects.toThrow(BadRequestException);

    await reviews.decide(started.id, all('approve'), FIRM);
    await expect(
      reviews.decide(started.id, all('discard'), FIRM),
    ).rejects.toThrow(ConflictException);
  });

  it('records the failure and frees the document when the contract cannot be read', async () => {
    vi.spyOn(pipeline, 'readContract').mockRejectedValue(
      new ToolError('No text could be read from this PDF.'),
    );
    const started = await reviews.start({ documentId: 'doc-1' }, FIRM);
    await drain();
    const review = await reviews.get(started.id, FIRM);
    expect(review.stage).toBe('failed');
    expect(review.error).toContain('No text could be read');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('asks the default questions when the planner fails', async () => {
    vi.spyOn(pipeline, 'plan').mockRejectedValue(new Error('provider down'));
    const started = await reviews.start({ documentId: 'doc-1' }, FIRM);
    await drain();
    const draft = (await reviews.get(started.id, FIRM)).draft!;
    expect(draft.plannerFailed).toBe(true);
    // The ISS point has no question by code; every other one gets the default.
    const asked = draft.points.filter((p) => p.tax !== 'ISS');
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((p) => p.question && p.status === 'answered')).toBe(
      true,
    );
  });

  it('stops asking at the limit and says which points were skipped', async () => {
    answer
      .mockImplementationOnce(async (q: string) => answered(q))
      .mockImplementationOnce(async () => {
        throw new RunBudgetExceededError('r', 'cost', { cost: 0.05, calls: 9 });
      });
    const started = await reviews.start({ documentId: 'doc-1' }, FIRM);
    await drain();
    const draft = (await reviews.get(started.id, FIRM)).draft as ReviewDraft;
    expect(draft.limitReached).toBe('cost');
    expect(draft.points.map((p) => p.status)).toEqual([
      'out_of_scope',
      'answered',
      'skipped',
      'skipped',
    ]);
    expect(answer).toHaveBeenCalledTimes(2);
  });

  it('marks one point as failed and answers the others', async () => {
    answer.mockImplementation(async (q: string) => {
      if (q.includes('reequilibrar')) throw new Error('timeout');
      return answered(q);
    });
    const started = await reviews.start({ documentId: 'doc-1' }, FIRM);
    await drain();
    const draft = (await reviews.get(started.id, FIRM)).draft!;
    expect(draft.points.map((p) => p.status)).toEqual([
      'out_of_scope',
      'answered',
      'failed',
      'answered',
    ]);
    expect(draft.limitReached).toBeNull();
  });

  it('expires a draft nobody reviews', async () => {
    const started = await reviews.start({ documentId: 'doc-1' }, FIRM);
    await drain();
    clock.advance('15d');
    await worker.drain();
    expect((await row(started.id)).stage).toBe('expired');
  });
});
