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
import { fuseRrf, retrieveAll } from './hybrid-search.js';
import { type SearchHit, searchByKeywords } from './search-methods.js';

const LINES = [
  'Art. 1º A alíquota do imposto é fixada em lei.',
  'Art. 2º A base de cálculo é o valor da operação.',
  'Art. 3º Os contribuintes são as pessoas que realizam a operação.',
  'Art. 4º A denúncia espontânea exclui a multa de mora.',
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

// Points every text at the same direction except the one about "multa", so
// the semantic ranking is known: art4 first, the rest tied and ordered by id.
let embedCalls = 0;
const fake: Embedder = {
  model: EMBEDDING_MODEL,
  dimensions: EMBEDDING_DIMENSIONS,
  embed: async (texts) => {
    embedCalls++;
    return texts.map((text) =>
      Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) =>
        i === (text.includes('multa') ? 1 : 0) ? 1 : 0,
      ),
    );
  },
};

const keys = (hits: SearchHit[]) => hits.map((h) => h.provisionKey);

describe('keyword search (PostgreSQL full-text search)', () => {
  const client = new PGlite({ extensions: { vector, unaccent } });
  const db = drizzle({ client });

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: './drizzle' });
    await ingestParsed(db, [source]);
    await embedChunks(db, fake);
  });

  afterAll(async () => {
    await client.close();
  });

  it('ignores accents and matches word forms (stemming)', async () => {
    expect(keys(await searchByKeywords(db, 'aliquota'))).toEqual(['art1']);
    expect(keys(await searchByKeywords(db, 'contribuinte'))).toEqual(['art3']);
  });

  it('needs only some of the words, and ranks chunks with more of them first', async () => {
    const hits = await searchByKeywords(
      db,
      'qual a base de cálculo da operação?',
    );
    expect(keys(hits)[0]).toBe('art2'); // base, cálculo and operação
    expect(keys(hits)).toContain('art3'); // only operação
    expect(hits[0].score).toBeGreaterThan(hits[1].score);
  });

  it('returns nothing for a question made only of stop words', async () => {
    expect(await searchByKeywords(db, 'o que é de')).toEqual([]);
  });

  it('runs the three methods with one embedding call', async () => {
    embedCalls = 0;
    const all = await retrieveAll(db, fake, 'multa de mora', {
      k: 3,
      keyword: true,
    });
    expect(embedCalls).toBe(1);
    expect(keys(all.semantic)[0]).toBe('art4');
    expect(keys(all.keyword)).toEqual(['art4']);
    expect(keys(all.hybrid)[0]).toBe('art4');
    expect(all.hybrid).toHaveLength(3);
  });

  it('skips keyword search and hybrid unless asked, as answers do', async () => {
    const all = await retrieveAll(db, fake, 'multa de mora', { k: 3 });
    expect(all.keyword).toEqual([]);
    expect(all.candidates.keyword).toEqual([]);
    expect(all.hybrid).toEqual([]);
    expect(keys(all.semantic)[0]).toBe('art4');
  });
});

describe('fuseRrf', () => {
  const h = (chunkId: number): SearchHit => ({
    chunkId,
    norm: 'N',
    provisionKey: `art${chunkId}`,
    citation: '',
    content: '',
    wholeArticle: false,
    score: 0,
  });

  it('puts a chunk found by both methods above one that tops only one list', () => {
    const fused = fuseRrf([
      [h(1), h(2)],
      [h(3), h(2)],
    ]);
    expect(fused[0].chunkId).toBe(2);
    expect(fused[0].score).toBeCloseTo(2 / 62);
    expect(fused.map((x) => x.chunkId)).toEqual([2, 1, 3]);
  });

  it('applies weights per list', () => {
    const fused = fuseRrf([[h(1)], [h(2)]], { weights: [1, 2] });
    expect(fused.map((x) => x.chunkId)).toEqual([2, 1]);
  });

  it('keeps every chunk only once', () => {
    expect(fuseRrf([[h(1), h(1)], [h(1)]])).toHaveLength(1);
  });
});
