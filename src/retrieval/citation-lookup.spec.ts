import { PGlite } from '@electric-sql/pglite';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { vector } from '@electric-sql/pglite-pgvector';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from '../db/schema.js';
import { embedChunks } from '../embeddings/embed-chunks.js';
import type { Embedder } from '../embeddings/embedder.js';
import {
  ingestCorpus,
  ingestParsed,
  type ParsedSource,
} from '../ingestion/ingest-norms.js';
import { parseProvisions } from '../ingestion/legal-structure.js';
import { mergeCited, resolveCitations } from './citation-lookup.js';
import { extractCitations } from './citations.js';
import { retrieveAll } from './hybrid-search.js';
import { isWithin } from './provision-keys.js';
import type { SearchHit } from './search-methods.js';

describe('resolveCitations on the real corpus', () => {
  const client = new PGlite({ extensions: { vector, unaccent } });
  const db = drizzle({ client });

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: './drizzle' });
    await ingestCorpus(db, './data');
    // Loads the three real laws: well under 10 s locally, slower on CI runners.
  }, 60_000);

  afterAll(async () => {
    await client.close();
  });

  const resolve = (q: string) => resolveCitations(db, q, extractCitations(q));

  it('returns the cited article, whole or by parts, marked as cited', async () => {
    const { citations, hits } = await resolve('O que diz o art. 173 do CTN?');
    expect(citations[0]).toMatchObject({
      status: 'found',
      resolvedNorm: 'CTN',
    });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.cited && h.norm === 'CTN')).toBe(true);
    expect(hits[0].content).toContain('Art. 173.');
  });

  it('returns only chunks inside a cited paragraph or item', async () => {
    const { hits } = await resolve('art. 11, § 9º, da LC 214');
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits)
      expect(isWithin(h.provisionKey, 'art11§9')).toBe(true);
  });

  it('does not take a lettered article for a part of another', async () => {
    const { hits } = await resolve('art. 155 do CTN');
    expect(hits.map((h) => h.provisionKey)).not.toContain('art155-A');
  });

  it('reports a revoked provision with its note and no chunks', async () => {
    const { citations, hits } = await resolve(
      'o que diz o art. 217 da LC 214?',
    );
    expect(citations[0].status).toBe('revogado');
    expect(citations[0].marker).toMatch(/Revogad/);
    expect(hits).toEqual([]);
  });

  it('reports a citation that does not exist', async () => {
    const { citations, hits } = await resolve('art. 999 do CTN');
    expect(citations[0].status).toBe('not_found');
    expect(hits).toEqual([]);
  });

  it('marks an article without its law as ambiguous when nothing tells them apart', async () => {
    const { citations, hits } = await resolve('O que diz o art. 173?');
    expect(citations[0].status).toBe('ambiguous');
    expect(new Set(citations[0].candidates)).toEqual(
      new Set(['CTN', 'LC 214/2025', 'LC 227/2026']),
    );
    expect(new Set(hits.map((h) => h.norm)).size).toBe(3);
  });
});

describe('routed retrieval', () => {
  const law = (shortName: string, lines: string[]): ParsedSource => ({
    source: {
      file: 'raw/fake.html',
      shortName,
      kind: 'lei',
      number: shortName,
      year: 2000,
      title: shortName,
      sourceUrl: 'https://example.test',
      sourceSha256: 'x',
      downloadedOn: '2026-12-01',
      bytes: Buffer.alloc(0),
    },
    provisions: parseProvisions(lines, { shortName }).provisions,
    warnings: [],
  });

  // One direction per topic word, so similarity is known.
  const TOPICS = ['decadência', 'combustível', 'homologação'];
  const fake: Embedder = {
    model: EMBEDDING_MODEL,
    dimensions: EMBEDDING_DIMENSIONS,
    embed: async (texts) =>
      texts.map((t) =>
        Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) =>
          i === 50
            ? 0.01
            : TOPICS[i] && t.toLowerCase().includes(TOPICS[i])
              ? 1
              : 0,
        ),
      ),
  };

  const client = new PGlite({ extensions: { vector, unaccent } });
  const db = drizzle({ client });

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: './drizzle' });
    await ingestParsed(db, [
      law('LEI A', [
        'Art. 1º A decadência extingue o crédito em cinco anos.',
        'Art. 2º A homologação ocorre em cinco anos do fato gerador.',
        'Art. 3º Outro assunto.',
      ]),
      law('LEI B', [
        'Art. 1º A base do combustível é a quantidade.',
        'Art. 2º Outro tema.',
      ]),
    ]);
    await embedChunks(db, fake);
  });

  afterAll(async () => {
    await client.close();
  });

  it('picks the law whose article is closest to the question', async () => {
    const all = await retrieveAll(db, fake, 'O art. 1º trata de decadência?', {
      k: 3,
    });
    expect(all.citations[0]).toMatchObject({
      status: 'found',
      resolvedNorm: 'LEI A',
      resolvedBy: 'similarity',
    });
    expect(all.routed[0]).toMatchObject({
      norm: 'LEI A',
      provisionKey: 'art1',
      cited: true,
    });
  });

  it('puts the cited article first and keeps searching for the rest', async () => {
    const all = await retrieveAll(
      db,
      fake,
      'O art. 1º da LEI A vale com homologação?',
      { k: 3 },
    );
    // The test aliases are not the defaults, so the law is resolved by similarity here.
    expect(all.routed[0].provisionKey).toBe('art1');
    expect(all.routed.map((h) => h.provisionKey)).toContain('art2');
  });

  it('changes nothing for a question that cites no provision', async () => {
    const all = await retrieveAll(db, fake, 'homologação em cinco anos', {
      k: 3,
    });
    expect(all.citations).toEqual([]);
    expect(all.routed).toEqual(all.semantic);
  });
});

describe('mergeCited', () => {
  const h = (chunkId: number, cited = false): SearchHit => ({
    chunkId,
    norm: 'N',
    provisionKey: `art${chunkId}`,
    citation: '',
    content: '',
    wholeArticle: false,
    score: 0,
    cited,
  });

  it('keeps cited first, removes repeats and stops at k', () => {
    const out = mergeCited([h(1, true), h(2, true)], [h(2), h(3), h(4)], 3);
    expect(out.map((x) => x.chunkId)).toEqual([1, 2, 3]);
    expect(out[1].cited).toBe(true);
  });
});
