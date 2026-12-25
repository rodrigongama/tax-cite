import { ReviewsService } from '../review/reviews.service.js';
import { type INestApplication, Injectable } from '@nestjs/common';
import {
  ApiKeyProvider,
  Authenticate,
  AuthenticationModule,
  AuthenticationRegistry,
} from '@nestjs/authentication';
import { McpModule } from '@nestjs/mcp';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Client } from '../auth/client.js';
import { AnswerService } from '../answer/answer.service.js';
import { DocumentsService } from '../documents/documents.service.js';
import { ContractExtractor } from '../extraction/contract-extractor.js';
import { RetrievalService } from '../retrieval/retrieval.service.js';
import {
  CNPJ_LOOKUP,
  OCR_ENGINE_FACTORY,
  PNCP_CLIENT,
  TaxCiteTools,
} from '../tools/taxcite-tools.service.js';
import { TOOL_NAMES } from '../tools/tool-definitions.js';
import { ToolError } from '../tools/tool-error.js';
import { connectTaxCite, type TaxCiteConnection } from './mcp-client.js';
import { mcpServerOptions } from './mcp-options.js';
import { TaxCiteMcp } from './taxcite.mcp.js';

const READER: Client = {
  keyId: 'reader',
  name: 'Reader',
  scopes: ['legislation:read'],
  consentBy: null,
  consentAt: null,
};
const FIRM: Client = {
  keyId: 'firm',
  name: 'Firm',
  scopes: ['legislation:read', 'answer', 'extract', 'documents:upload'],
  consentBy: 'Ana, partner',
  consentAt: new Date('2026-12-20'),
};

/** API keys in memory: the same provider class the app extends, without the database. */
@Injectable()
class TestKeys extends ApiKeyProvider<Client> {
  readonly issued = new Map<string, { hash: string; user: Client }>();
  constructor(registry: AuthenticationRegistry) {
    super({ prefix: 'taxcite' });
    registry.registerProvider(this, { order: 1 });
  }
  issue(user: Client): string {
    const { key, id, hash } = this.generate();
    this.issued.set(id, { hash, user });
    return key;
  }
  protected findKey(id: string) {
    return this.issued.get(id) ?? null;
  }
}

const retrieval = {
  search: vi.fn(async () => [
    {
      chunkId: 1,
      norm: 'CTN',
      provisionKey: 'art173',
      citation: 'CTN, art. 173',
      content:
        'Art. 173. O direito de a Fazenda Pública constituir o crédito...',
      wholeArticle: true,
      score: 0.9,
    },
  ]),
  retrieve: vi.fn(async (citation: string) =>
    citation.includes('art.')
      ? {
          hits: [
            {
              chunkId: 2,
              norm: 'CTN',
              provisionKey: 'art3',
              citation: 'CTN, art. 3º',
              content: 'Art. 3º Tributo é toda prestação pecuniária...',
              wholeArticle: true,
              score: 1,
              cited: true,
            },
          ],
          citations: [
            {
              raw: 'art. 3º',
              norm: 'CTN',
              key: 'art3',
              status: 'found' as const,
              resolvedNorm: 'CTN',
            },
          ],
        }
      : { hits: [], citations: [] },
  ),
  expandToArticles: vi.fn(async (hits: unknown[]) => hits),
};
const documents = {
  open: vi.fn(async () => {
    throw new ToolError('Document x was not found.');
  }),
};

describe('TaxCite over MCP (Streamable HTTP)', () => {
  let app: INestApplication;
  let url: string;
  let keys: TestKeys;
  const open: TaxCiteConnection[] = [];
  const connect = async (apiKey?: string) => {
    const c = await connectTaxCite({ url, apiKey });
    open.push(c);
    return c;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        AuthenticationModule.forRoot({}),
        McpModule.forRoot({
          ...mcpServerOptions(),
          decorators: [Authenticate({ optional: true })],
        }),
      ],
      providers: [
        TestKeys,
        TaxCiteMcp,
        TaxCiteTools,
        { provide: RetrievalService, useValue: retrieval },
        { provide: AnswerService, useValue: {} },
        { provide: ContractExtractor, useValue: {} },
        { provide: DocumentsService, useValue: documents },
        {
          provide: CNPJ_LOOKUP,
          useValue: { lookup: async () => ({ legalName: 'TJMG' }) },
        },
        { provide: PNCP_CLIENT, useValue: {} },
        { provide: OCR_ENGINE_FACTORY, useValue: () => ({}) },
        { provide: ReviewsService, useValue: {} },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
    url = `${await app.getUrl()}/mcp`;
    keys = app.get(TestKeys);
  });

  afterAll(async () => {
    await Promise.all(open.map((c) => c.close()));
    await app.close();
  });

  it('lists the public tools to a caller without a key', async () => {
    const { listed } = await connect();
    expect(listed.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    const search = listed.find((t) => t.name === 'search_legislation')!;
    expect(search.description).toContain('Do not use it when the user cites');
    expect(search.inputSchema.required).toEqual(['query']);
  });

  it('shows a key only the tools its scopes allow', async () => {
    const { listed } = await connect(keys.issue(READER));
    expect(listed.map((t) => t.name).sort()).toEqual([
      'lookup_citation',
      'lookup_cnpj',
      'search_legislation',
    ]);
  });

  it('refuses a key that does not exist', async () => {
    await expect(connect('taxcite_nope_nope')).rejects.toThrow();
  });

  it('runs a tool and returns its result', async () => {
    const { tools } = await connect(keys.issue(FIRM));
    const result = await tools.search_legislation.execute!({
      query: 'decadência',
    });
    expect(result).toMatchObject({
      provisions: [{ citation: 'CTN, art. 173' }],
    });
    expect(retrieval.search).toHaveBeenCalledWith('decadência', 5);
  });

  it("returns a tool's error to the model with what to do next", async () => {
    const { tools } = await connect();
    const result = await tools.lookup_citation.execute!({
      citation: 'prazo de decadência',
    });
    expect(result).toMatchObject({
      error: expect.stringContaining('use search_legislation'),
    });
  });

  it('tells a caller without a key that documents need one', async () => {
    const { tools } = await connect();
    const result = await tools.read_nfse.execute!({
      documentId: '6f1c1c9e-3b1e-4a4e-9f6e-2d1a9d0c0b11',
    });
    expect(result).toMatchObject({
      error: expect.stringContaining('need an API key'),
    });
  });

  it('serves the provision resource and the review prompt', async () => {
    const { client } = await connect();
    const resource = await client.readResource({
      uri: `taxcite://provision/${encodeURIComponent('art. 3º do CTN')}`,
    });
    expect(JSON.stringify(resource.contents)).toContain('Tributo é toda');
    expect(retrieval.retrieve).toHaveBeenLastCalledWith('art. 3º do CTN', 3);
    const prompt = await client.getPrompt({
      name: 'review_contract',
      arguments: { contract: '49942422000175-2-000467/2026' },
    });
    expect(JSON.stringify(prompt.messages)).toContain(
      'pncpId \\"49942422000175-2-000467/2026\\"',
    );
  });
});
