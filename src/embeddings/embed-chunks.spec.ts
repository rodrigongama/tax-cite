import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { vector } from '@electric-sql/pglite-pgvector';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { ingestParsed, type ParsedSource } from '../ingestion/ingest-norms.js';
import { parseProvisions } from '../ingestion/legal-structure.js';
import { embedChunks } from './embed-chunks.js';
import { createOpenRouterEmbedder } from './embedder.js';

const LINES = [
  'Art. 1º Este código trata do imposto sobre a renda.',
  'Art. 2º O fato gerador ocorre na disponibilidade da renda.',
  'Art. 3º A base de cálculo é o montante da renda.',
  'Art. 4º O contribuinte é quem tem a disponibilidade da renda.',
  'Art. 5º A alíquota é fixada em lei.',
];

const source: ParsedSource = {
  source: {
    file: 'raw/fake.html',
    shortName: 'LEI 1/2000',
    kind: 'lei',
    number: '1',
    year: 2000,
    title: 'Lei de teste',
    sourceUrl: 'https://example.test/lei',
    sourceSha256: 'x',
    downloadedOn: '2026-12-01',
    bytes: Buffer.alloc(0),
  },
  provisions: parseProvisions(LINES, { shortName: 'LEI 1/2000' }).provisions,
  warnings: [],
};

// A stand-in for OpenRouter: records requests and answers with fake vectors.
interface Recorded {
  auth: string | undefined;
  body: { model: string; input: string[]; encoding_format: string };
}

describe('embedChunks', () => {
  const client = new PGlite({ extensions: { vector, unaccent } });
  const db = drizzle({ client });
  let server: Server;
  let baseUrl: string;
  let requests: Recorded[];
  /** Status codes to answer with, one per request; empty means 200. */
  let script: number[];
  let dimensions: number;

  const embedder = (overrides: { maxRetries?: number; dims?: number } = {}) =>
    createOpenRouterEmbedder({
      apiKey: 'test-key',
      baseUrl,
      maxRetries: overrides.maxRetries ?? 0,
      sleep: async () => {},
      dimensions: overrides.dims,
    });

  const state = async () =>
    (
      await client.query<{ total: number; filled: number }>(
        `select count(*)::int as total, count(embedding)::int as filled from chunk`,
      )
    ).rows[0];

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: './drizzle' });
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const body = JSON.parse(raw) as Recorded['body'];
        requests.push({ auth: req.headers.authorization, body });
        const status = script.shift() ?? 200;
        if (status !== 200) {
          res.writeHead(status).end('nope');
          return;
        }
        const data = body.input
          .map((text, index) => ({
            index,
            embedding: Array.from({ length: dimensions }, (_, i) =>
              i === 0 ? text.length : 0,
            ),
          }))
          .reverse(); // out of order on purpose: the client must sort by index
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.close();
    await client.close();
  });

  beforeEach(async () => {
    requests = [];
    script = [];
    dimensions = 1024;
    await ingestParsed(db, [source]); // recreates the chunk set with no vectors
  });

  afterEach(() => {
    requests = [];
  });

  it('embeds every chunk in batches and stores each vector with its own chunk', async () => {
    const batches: number[] = [];
    const summary = await embedChunks(db, embedder(), {
      batchSize: 2,
      onBatch: (done) => batches.push(done),
    });

    expect(summary).toMatchObject({ embedded: 5, remaining: 0 });
    expect(batches).toEqual([2, 4, 5]);
    expect(requests.map((r) => r.body.input.length)).toEqual([2, 2, 1]);
    expect(requests[0].auth).toBe('Bearer test-key');
    expect(requests[0].body.model).toBe('baai/bge-m3');
    expect(requests[0].body.encoding_format).toBe('float');
    expect(await state()).toEqual({ total: 5, filled: 5 });

    // The first number of each fake vector is the text length: it must match its own chunk.
    const rows = (
      await client.query<{ len: number; first: number; dims: number }>(
        `select length(content)::int as len,
                vector_dims(embedding) as dims,
                split_part(replace(embedding::text,'[',''), ',', 1)::float::int as first
         from chunk`,
      )
    ).rows;
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row.first).toBe(row.len);
      expect(row.dims).toBe(1024);
    }
  });

  it('does nothing on a second run: no requests, no changes', async () => {
    await embedChunks(db, embedder(), { batchSize: 3 });
    requests = [];

    const again = await embedChunks(db, embedder(), { batchSize: 3 });
    expect(again).toMatchObject({ embedded: 0, remaining: 0 });
    expect(requests).toHaveLength(0);
  });

  it('keeps finished batches when a later one fails, and continues on the next run', async () => {
    script = [200, 500]; // second request fails and is not retried
    await expect(
      embedChunks(db, embedder({ maxRetries: 0 }), { batchSize: 2 }),
    ).rejects.toThrow(/HTTP 500/);
    expect(await state()).toEqual({ total: 5, filled: 2 });

    requests = [];
    const summary = await embedChunks(db, embedder(), { batchSize: 2 });
    expect(summary).toMatchObject({ embedded: 3, remaining: 0 });
    expect(requests.flatMap((r) => r.body.input)).toHaveLength(3);
  });

  it('retries rate limits and server errors, then succeeds', async () => {
    script = [429, 503];
    const summary = await embedChunks(db, embedder({ maxRetries: 3 }), {
      batchSize: 10,
    });
    expect(summary.embedded).toBe(5);
    expect(requests).toHaveLength(3); // two failures, one success
  });

  it('does not retry a client error such as a bad key', async () => {
    script = [401];
    await expect(embedChunks(db, embedder({ maxRetries: 3 }))).rejects.toThrow(
      /HTTP 401/,
    );
    expect(requests).toHaveLength(1);
    expect(await state()).toEqual({ total: 5, filled: 0 });
  });

  it('stops at --limit', async () => {
    const summary = await embedChunks(db, embedder(), {
      batchSize: 2,
      limit: 3,
    });
    expect(summary).toMatchObject({ embedded: 3, remaining: 2 });
    expect(requests.map((r) => r.body.input.length)).toEqual([2, 1]);
  });

  it('rejects vectors of the wrong size and stores nothing', async () => {
    dimensions = 768;
    await expect(embedChunks(db, embedder())).rejects.toThrow(
      /Expected 1024 dimensions/,
    );
    expect(await state()).toEqual({ total: 5, filled: 0 });
  });

  it('refuses an embedder whose model is not the one the chunk set was built for', async () => {
    const other = createOpenRouterEmbedder({
      apiKey: 'k',
      baseUrl,
      model: 'qwen/qwen3-embedding-8b',
    });
    await expect(embedChunks(db, other)).rejects.toThrow(
      /expects baai\/bge-m3/,
    );
    expect(requests).toHaveLength(0);
  });

  it('says to run ingest first when the chunk set does not exist', async () => {
    await expect(
      embedChunks(db, embedder(), { chunkSetName: 'missing' }),
    ).rejects.toThrow(/npm run ingest/);
  });
});
