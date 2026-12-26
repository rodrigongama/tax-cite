import { PGlite } from '@electric-sql/pglite';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { vector } from '@electric-sql/pglite-pgvector';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ingestCorpus } from '../ingestion/ingest-norms.js';
import { OMITTED, branchKey, expandToArticles } from './article-expansion.js';
import { parseRef } from './provision-keys.js';
import { hitMatches } from './retrieval-eval.js';
import type { SearchHit } from './search-methods.js';

const hit = (
  norm: string,
  provisionKey: string,
  over: Partial<SearchHit> = {},
): SearchHit => ({
  chunkId: provisionKey.length,
  norm,
  provisionKey,
  citation: `${norm}, ${provisionKey}`,
  content: `${norm} | Cabeçalho\nTexto do chunk de ${provisionKey}`,
  wholeArticle: false,
  score: 0.5,
  ...over,
});

describe('branchKey', () => {
  it('finds the top-level part of an article', () => {
    expect(branchKey('art26-IV')).toBe('art26-IV');
    expect(branchKey('art26§2-II-a')).toBe('art26§2');
    expect(branchKey('art26§5-A-I-b')).toBe('art26§5-A');
    expect(branchKey('art26§5-I')).toBe('art26§5');
    expect(branchKey('art155§u')).toBe('art155§u');
    expect(branchKey('art155-A§1')).toBe('art155-A§1');
    expect(branchKey('art26')).toBe('art26');
  });
});

describe('expandToArticles on the real corpus', () => {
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

  it('merges chunks of one article into the whole article, at the best rank', async () => {
    const [source] = await expandToArticles(db, [
      hit('CTN', 'art151-VI', { cited: true }),
      hit('CTN', 'art151-III'),
    ]);
    expect(source).toMatchObject({
      norm: 'CTN',
      provisionKey: 'art151',
      citation: 'CTN, art. 151',
      wholeArticle: true,
      cited: true,
      chunkId: 'art151-VI'.length,
    });
    expect(source.covers).toBeUndefined();
    const lines = source.content.split('\n');
    expect(lines[0]).toBe('CTN | Cabeçalho');
    expect(lines[1]).toMatch(/^Art\. 151\. Suspendem/);
    expect(source.content).toContain('I - moratória;');
    expect(source.content).toContain('VI - o parcelamento.');
    expect(source.content).toContain('X - a aceitação');
    expect(source.content).not.toContain(OMITTED);
    expect(hitMatches(source, parseRef('CTN:art151-X'))).toBe(true);
  });

  it('gives a long article in part: the caput and the parts the hits came from', async () => {
    const [source] = await expandToArticles(
      db,
      [hit('LC 214/2025', 'art26§10'), hit('LC 214/2025', 'art26-IV')],
      { maxArticleChars: 6000 },
    );
    expect(source.wholeArticle).toBe(false);
    expect(source.provisionKey).toBe('art26');
    expect(source.covers).toEqual(['art26§10', 'art26-IV']);
    expect(source.content).toMatch(/Art\. 26\. Não são contribuintes/);
    expect(source.content).toContain('IV - nanoempreendedor');
    expect(source.content).toContain('§ 10 Para fins de enquadramento');
    expect(source.content).not.toContain('I - condomínio edilício');
    expect(source.content).toContain(OMITTED);
    expect(source.content.length).toBeLessThan(4000);
    expect(hitMatches(source, parseRef('LC 214/2025:art26-IV'))).toBe(true);
    expect(hitMatches(source, parseRef('LC 214/2025:art26-I'))).toBe(false);
  });

  it('gives art. 26 whole by default and lists the keys of its provisions', async () => {
    const [source] = await expandToArticles(db, [
      hit('LC 214/2025', 'art26§10'),
    ]);
    expect(source.wholeArticle).toBe(true);
    expect(source.content).toContain('I - condomínio edilício');
    expect(source.provisionKeys).toContain('art26-IV');
    expect(source.provisionKeys).toContain('art26§10');
    expect(source.provisionKeys).toContain('art26§1-V');
    expect(source.provisionKeys).not.toContain('art26§1-VI');
  });

  it('keeps a lettered article out of the article with the same number', async () => {
    const [source] = await expandToArticles(db, [hit('CTN', 'art155-I')]);
    expect(source.provisionKey).toBe('art155');
    expect(source.content).toContain('Parágrafo único.');
    expect(source.content).not.toContain('Art. 155-A');
  });

  it('keeps status sources, orders articles by their best hit and caps them', async () => {
    const status = hit('LC 214/2025', 'art217', { chunkId: -1 });
    const sources = await expandToArticles(
      db,
      [
        status,
        hit('CTN', 'art173-I'),
        hit('CTN', 'art151-VI'),
        hit('CTN', 'art173-II'),
        hit('CTN', 'art150§4'),
      ],
      { maxSources: 3 },
    );
    expect(sources[0]).toBe(status);
    expect(sources.slice(1).map((s) => s.provisionKey)).toEqual([
      'art173',
      'art151',
    ]);
  });
});
