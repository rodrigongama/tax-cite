import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { vector } from '@electric-sql/pglite-pgvector';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from '../db/schema.js';
import { embedChunks } from '../embeddings/embed-chunks.js';
import type { Embedder } from '../embeddings/embedder.js';
import { ingestParsed, type ParsedSource } from '../ingestion/ingest-norms.js';
import { parseProvisions } from '../ingestion/legal-structure.js';
import { retrieve, retrieveAll } from './hybrid-search.js';
import {
  type Reranker,
  createOpenRouterReranker,
  rerankHits,
  unionHits,
} from './reranker.js';
import type { SearchHit } from './search-methods.js';

const hit = (chunkId: number, content = ''): SearchHit => ({
  chunkId,
  norm: 'N',
  provisionKey: `art${chunkId}`,
  citation: '',
  content,
  wholeArticle: false,
  score: 0,
});

describe('OpenRouter reranker client', () => {
  let server: Server;
  let baseUrl: string;
  let bodies: Array<{ model: string; query: string; documents: string[] }>;
  let statuses: number[];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const body = JSON.parse(raw) as (typeof bodies)[number];
        bodies.push(body);
        const status = statuses.shift() ?? 200;
        if (status !== 200) {
          res.writeHead(status).end('nope');
          return;
        }
        // Score = how many query words the document contains; out of order on purpose.
        const words = body.query.split(' ');
        const results = body.documents.map((d, index) => ({
          index,
          relevance_score: words.filter((w) => d.includes(w)).length / 10,
          document: { text: d },
        }));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ results: results.reverse() }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    bodies = [];
    statuses = [];
  });

  afterAll(() => {
    server.close();
  });

  const client = (maxRetries = 0) =>
    createOpenRouterReranker({
      apiKey: 'k',
      baseUrl,
      maxRetries,
      sleep: async () => {},
    });

  it('sends model, query and documents, and returns them best first', async () => {
    const ranked = await client().rerank('prazo decadência', [
      'nada',
      'prazo de decadência',
      'prazo',
    ]);
    expect(bodies[0]).toEqual({
      model: 'cohere/rerank-5-fast',
      query: 'prazo decadência',
      documents: ['nada', 'prazo de decadência', 'prazo'],
    });
    expect(ranked.map((r) => r.index)).toEqual([1, 2, 0]);
  });

  it('makes no request for an empty list', async () => {
    expect(await client().rerank('q', [])).toEqual([]);
    expect(bodies).toHaveLength(0);
  });

  it('retries rate limits but not a bad key', async () => {
    statuses = [429];
    await client(2).rerank('a', ['a']);
    expect(bodies).toHaveLength(2);

    bodies = [];
    statuses = [401];
    await expect(client(2).rerank('a', ['a'])).rejects.toThrow(/HTTP 401/);
    expect(bodies).toHaveLength(1);
  });

  it('reorders hits and keeps unscored ones at the end', async () => {
    const partial: Reranker = {
      model: 'm',
      rerank: async () => [{ index: 2, score: 0.9 }],
    };
    const out = await rerankHits(partial, 'q', [hit(1), hit(2), hit(3)]);
    expect(out.map((h) => h.chunkId)).toEqual([3, 1, 2]);
    expect(out[0].score).toBe(0.9);
  });

  it('joins candidate lists without repeating a chunk', () => {
    expect(
      unionHits([hit(1), hit(2)], [hit(2), hit(3)]).map((h) => h.chunkId),
    ).toEqual([1, 2, 3]);
  });
});

describe('rerank in retrieveAll', () => {
  const law: ParsedSource = {
    source: {
      file: 'raw/fake.html',
      shortName: 'LEI 1/2000',
      kind: 'lei',
      number: '1',
      year: 2000,
      title: 'Lei',
      sourceUrl: 'https://example.test',
      sourceSha256: 'x',
      downloadedOn: '2026-12-01',
      bytes: Buffer.alloc(0),
    },
    provisions: parseProvisions(
      [
        'Art. 1º A decadência do crédito ocorre em cinco anos.',
        'Art. 2º O fantasy sport sujeita-se ao imposto seletivo.',
        'Art. 3º A homologação ocorre em cinco anos.',
      ],
      { shortName: 'LEI 1/2000' },
    ).provisions,
    warnings: [],
  };

  // Semantic search only "understands" decadência; fantasy sport is reachable by keywords.
  const embedder: Embedder = {
    model: EMBEDDING_MODEL,
    dimensions: EMBEDDING_DIMENSIONS,
    embed: async (texts) =>
      texts.map((t) =>
        Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) =>
          i === 0 ? (t.includes('decadência') ? 1 : 0.01) : i === 1 ? 0.01 : 0,
        ),
      ),
  };
  // A reranker that likes chunks mentioning "fantasy".
  const reranker: Reranker = {
    model: 'fake',
    rerank: async (_q, docs) =>
      docs
        .map((d, index) => ({ index, score: d.includes('fantasy') ? 1 : 0 }))
        .sort((a, b) => b.score - a.score),
  };

  const client = new PGlite({ extensions: { vector, unaccent } });
  const db = drizzle({ client });

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: './drizzle' });
    await ingestParsed(db, [law]);
    await embedChunks(db, embedder);
  });

  afterAll(async () => {
    await client.close();
  });

  it('is absent without a reranker', async () => {
    const all = await retrieveAll(db, embedder, 'fantasy sport', { k: 3 });
    expect(all.rerank).toBeUndefined();
    expect(all.timings.rerankMs).toBeUndefined();
  });

  it('times each stage', async () => {
    const { timings } = await retrieveAll(db, embedder, 'fantasy sport', {
      k: 3,
      reranker,
    });
    for (const ms of [timings.embedMs, timings.searchMs, timings.rerankMs!]) {
      expect(ms).toBeGreaterThanOrEqual(0);
    }
    expect(timings.totalMs).toBeGreaterThanOrEqual(
      timings.embedMs + timings.searchMs,
    );
  });

  it('reorders the semantic candidates', async () => {
    const all = await retrieveAll(db, embedder, 'fantasy sport', {
      k: 3,
      reranker,
    });
    expect(all.rerank![0].provisionKey).toBe('art2');
  });

  it('falls back to cited + semantic when the reranker fails', async () => {
    const broken: Reranker = {
      model: 'broken',
      rerank: () => Promise.reject(new Error('HTTP 503')),
    };
    const all = await retrieveAll(db, embedder, 'fantasy sport', {
      k: 3,
      reranker: broken,
    });
    expect(all.rerank).toBeUndefined();
    expect(all.rerankError).toMatch(/503/);
    const hits = await retrieve(db, embedder, 'fantasy sport', 'rerank', {
      k: 3,
      reranker: broken,
    });
    expect(hits).toEqual(all.routed);
  });

  it('sends only the rerank pool to the reranker, and fetches no more', async () => {
    const seen: number[] = [];
    const counting: Reranker = {
      model: 'counting',
      rerank: async (q, docs) => {
        seen.push(docs.length);
        return reranker.rerank(q, docs);
      },
    };
    const all = await retrieveAll(db, embedder, 'fantasy sport', {
      k: 1,
      reranker: counting,
      rerankCandidates: 2,
    });
    expect(seen).toEqual([2]);
    expect(all.candidates.semantic).toHaveLength(2);
  });

  it('keeps cited provisions first, whatever the reranker says', async () => {
    const all = await retrieveAll(db, embedder, 'o art. 3º e o fantasy sport', {
      k: 3,
      reranker,
    });
    expect(all.rerank![0]).toMatchObject({ provisionKey: 'art3', cited: true });
    expect(all.rerank![1].provisionKey).toBe('art2');
  });
});
