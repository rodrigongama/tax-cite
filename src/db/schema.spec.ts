import { PGlite } from '@electric-sql/pglite';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { vector } from '@electric-sql/pglite-pgvector';
import { cosineDistance, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  chunk,
  chunkSet,
  EMBEDDING_DIMENSIONS,
  norm,
  provision,
  provisionVersion,
} from './schema.js';

// Applies the real migrations to an in-process PostgreSQL (PGlite) with pgvector.
describe('database schema', () => {
  const client = new PGlite({ extensions: { vector, unaccent } });
  const db = drizzle({ client });

  let provisionId: number;
  let versionId: number;
  let chunkSetId: number;

  const unit = (axis: number) =>
    Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) =>
      i === axis ? 1 : 0,
    );

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: './drizzle' });

    const [n] = await db
      .insert(norm)
      .values({
        shortName: 'LC 214/2025',
        kind: 'lei_complementar',
        number: '214',
        year: 2025,
        title: 'Institui o IBS, a CBS e o IS',
        sourceUrl: 'https://www.planalto.gov.br/ccivil_03/leis/lcp/lcp214.htm',
        sourceSha256: 'x',
        downloadedOn: '2026-12-18',
      })
      .returning({ id: norm.id });

    const [p] = await db
      .insert(provision)
      .values({
        normId: n.id,
        kind: 'artigo',
        label: 'art. 12',
        key: 'art12',
        position: 1,
        citation: 'LC 214/2025, art. 12',
      })
      .returning({ id: provision.id });
    provisionId = p.id;

    const [v] = await db
      .insert(provisionVersion)
      .values({ provisionId, text: 'A base de cálculo é o valor da operação.' })
      .returning({ id: provisionVersion.id });
    versionId = v.id;

    const [s] = await db
      .insert(chunkSet)
      .values({
        name: 'test',
        strategy: 'article',
        embeddingModel: 'baai/bge-m3',
        dimensions: EMBEDDING_DIMENSIONS,
      })
      .returning({ id: chunkSet.id });
    chunkSetId = s.id;
  });

  afterAll(async () => {
    await client.close();
  });

  it('allows only one current wording per provision', async () => {
    await expect(
      db
        .insert(provisionVersion)
        .values({ provisionId, text: 'Outra redação.' }),
    ).rejects.toThrow();

    await db.insert(provisionVersion).values({
      provisionId,
      text: 'Redação antiga.',
      status: 'substituido',
    });
  });

  it('finds chunks by Portuguese text search, ignoring accents', async () => {
    await db.insert(chunk).values({
      chunkSetId,
      provisionVersionId: versionId,
      content:
        'A base de cálculo da tributação do consumo é o valor da operação.',
    });

    const rows = await db
      .select({ id: chunk.id })
      .from(chunk)
      .where(
        sql`${chunk.tsv} @@ plainto_tsquery('pt_unaccent', 'calculo tributacao')`,
      );
    expect(rows).toHaveLength(1);
  });

  it('orders chunks by cosine distance', async () => {
    const [near, far] = await db
      .insert(chunk)
      .values([
        {
          chunkSetId,
          provisionVersionId: versionId,
          ordinal: 1,
          content: 'perto',
          embedding: unit(0),
        },
        {
          chunkSetId,
          provisionVersionId: versionId,
          ordinal: 2,
          content: 'longe',
          embedding: unit(1),
        },
      ])
      .returning({ id: chunk.id });

    const rows = await db
      .select({ id: chunk.id })
      .from(chunk)
      .where(sql`${chunk.embedding} is not null`)
      .orderBy(cosineDistance(chunk.embedding, unit(0)))
      .limit(2);

    expect(rows.map((r) => r.id)).toEqual([near.id, far.id]);
  });
});
