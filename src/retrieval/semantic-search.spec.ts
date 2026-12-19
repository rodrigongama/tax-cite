import { PGlite } from '@electric-sql/pglite';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { vector } from '@electric-sql/pglite-pgvector';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from '../db/schema.js';
import { embedChunks } from '../embeddings/embed-chunks.js';
import type { Embedder } from '../embeddings/embedder.js';
import { ingestParsed, type ParsedSource } from '../ingestion/ingest-norms.js';
import { parseProvisions } from '../ingestion/legal-structure.js';
import { searchSemantic } from './search-methods.js';

const LINES = [
  'Art. 1º A alíquota do imposto é fixada em lei.',
  'Art. 2º A base de cálculo é o valor da operação.',
  'Art. 3º O contribuinte é quem realiza a operação.',
  'Art. 4º O fato gerador ocorre na saída da mercadoria.',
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

// A toy embedder: one direction per topic word, so the nearest chunk is the one
// that mentions the same topics as the query.
const TOPICS = ['alíquota', 'base', 'contribuinte', 'fato gerador'];
const fake: Embedder = {
  model: EMBEDDING_MODEL,
  dimensions: EMBEDDING_DIMENSIONS,
  embed: async (texts) =>
    texts.map((text) => {
      const v = Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0);
      v[100] = 0.01; // keeps the vector non-zero when no topic matches
      TOPICS.forEach((topic, i) => {
        if (text.toLowerCase().includes(topic)) v[i] = 1;
      });
      return v;
    }),
};

describe('semantic search', () => {
  const client = new PGlite({ extensions: { vector, unaccent } });
  const db = drizzle({ client });

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: './drizzle' });
    await ingestParsed(db, [source]);
  });

  afterAll(async () => {
    await client.close();
  });

  it('returns nothing while no chunk has a vector', async () => {
    expect(await searchSemantic(db, fake, 'alíquota')).toEqual([]);
  });

  it('puts the chunk about the same topic first, with its citation and key', async () => {
    await embedChunks(db, fake);

    const [first, ...rest] = await searchSemantic(db, fake, 'qual a alíquota?');
    expect(first).toMatchObject({
      norm: 'LEI 1/2000',
      provisionKey: 'art1',
      citation: 'LEI 1/2000, art. 1º',
    });
    expect(first.content).toContain('A alíquota do imposto');
    expect(first.score).toBeGreaterThan(0.99);
    expect(rest.every((h) => h.score < first.score)).toBe(true);
  });

  it('orders by distance and respects k', async () => {
    const hits = await searchSemantic(db, fake, 'base e contribuinte', {
      k: 3,
    });
    expect(hits).toHaveLength(3);
    const scores = hits.map((h) => h.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(new Set(hits.slice(0, 2).map((h) => h.provisionKey))).toEqual(
      new Set(['art2', 'art3']),
    );
  });

  it('ignores chunks that have no vector yet', async () => {
    await client.query(
      `update chunk set embedding = null where content like '%alíquota%'`,
    );
    const hits = await searchSemantic(db, fake, 'alíquota', { k: 10 });
    expect(hits).toHaveLength(3);
    expect(hits.map((h) => h.provisionKey)).not.toContain('art1');
  });

  it('rejects an empty query before calling the embedding model', async () => {
    await expect(searchSemantic(db, fake, '   ')).rejects.toThrow(/empty/);
  });
});
