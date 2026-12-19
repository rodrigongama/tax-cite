import { PGlite } from '@electric-sql/pglite';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { vector } from '@electric-sql/pglite-pgvector';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { norm, provision, provisionVersion } from '../db/schema.js';
import { ingestCorpus } from './ingest-norms.js';

// Real official texts from data/raw, stored in an in-process PostgreSQL (PGlite)
// built from the real migrations.
describe('ingestCorpus', () => {
  const client = new PGlite({ extensions: { vector, unaccent } });
  const db = drizzle({ client });

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: './drizzle' });
  });

  afterAll(async () => {
    await client.close();
  });

  const articleNumbers = async (shortName: string) => {
    const rows = await db
      .select({ key: provision.key })
      .from(provision)
      .innerJoin(norm, eq(norm.id, provision.normId))
      .where(and(eq(norm.shortName, shortName), eq(provision.kind, 'artigo')));
    return new Set(rows.map((r) => Number(/^art(\d+)/.exec(r.key)![1])));
  };

  const wording = async (shortName: string, key: string) => {
    const [row] = await db
      .select({
        text: provisionVersion.text,
        status: provisionVersion.status,
        marker: provisionVersion.marker,
        amendedBy: provisionVersion.amendedByNormId,
        citation: provision.citation,
      })
      .from(provisionVersion)
      .innerJoin(provision, eq(provision.id, provisionVersion.provisionId))
      .innerJoin(norm, eq(norm.id, provision.normId))
      .where(and(eq(norm.shortName, shortName), eq(provision.key, key)));
    return row;
  };

  const normId = async (shortName: string) =>
    (
      await db
        .select({ id: norm.id })
        .from(norm)
        .where(eq(norm.shortName, shortName))
    )[0].id;

  it('stores every article of the three norms, with no gaps', async () => {
    const summary = await ingestCorpus(db, './data');
    expect(summary.map((s) => s.shortName)).toEqual([
      'LC 227/2026',
      'LC 214/2025',
      'CTN',
    ]);

    // Official numbering: CTN 1-218, LC 214 1-544, LC 227 1-182.
    for (const [shortName, last] of [
      ['CTN', 218],
      ['LC 214/2025', 544],
      ['LC 227/2026', 182],
    ] as const) {
      const numbers = await articleNumbers(shortName);
      const missing = Array.from({ length: last }, (_, i) => i + 1).filter(
        (n) => !numbers.has(n),
      );
      expect(missing, `${shortName} missing articles`).toEqual([]);
      expect(Math.max(...numbers)).toBe(last);
    }
  }, 60_000);

  it('keeps one wording per provision, with the wording in force', async () => {
    const [{ provisions, versions }] = (
      await db.execute(sql`
        select (select count(*) from provision)::int as provisions,
               (select count(*) from provision_version)::int as versions`)
    ).rows as { provisions: number; versions: number }[];
    expect(versions).toBe(provisions);

    // art. 11, § 9º of the LC 214 was reworded by the LC 227; the struck old text is gone.
    const lc227 = await normId('LC 227/2026');
    const current = await wording('LC 214/2025', 'art11§9');
    expect(current).toMatchObject({
      status: 'vigente',
      amendedBy: lc227,
      citation: 'LC 214/2025, art. 11, § 9º',
    });
    expect(current.text).toMatch(/^Nas aquisições de energia elétrica/);
    expect(current.marker).toContain(
      'Redação dada pela Lei Complementar nº 227',
    );

    // art. 4º, § 4º: the old wording cited art. 57, § 4º; the new one does not.
    const art4 = await wording('LC 214/2025', 'art4§4');
    expect(art4.text).not.toContain('art. 57');
    expect(art4.text).toContain('atividade econômica não habitual');
  });

  it('keeps revoked provisions, with no text and the status revogado', async () => {
    // Art. 217 of the LC 214 is struck whole; the LC 227 revoked it.
    const art217 = await wording('LC 214/2025', 'art217');
    expect(art217).toMatchObject({ status: 'revogado', text: '' });
    expect(art217.amendedBy).toBe(await normId('LC 227/2026'));

    // Arts. 52 to 58 of the CTN are listed as one revoked range.
    for (const n of [52, 55, 58]) {
      expect((await wording('CTN', `art${n}`)).status).toBe('revogado');
    }
  });

  it('links each provision to its parent inside the same norm', async () => {
    const orphans = (
      await db.execute(sql`
        select count(*)::int as n from provision c
        join provision p on p.id = c.parent_id
        where p.norm_id <> c.norm_id or p.position >= c.position`)
    ).rows[0] as { n: number };
    expect(orphans.n).toBe(0);

    const [row] = (
      await db.execute(sql`
        select p.key as parent_key, c.citation
        from provision c join provision p on p.id = c.parent_id
        join norm n on n.id = c.norm_id
        where n.short_name = 'LC 214/2025' and c.key = 'art11-I'`)
    ).rows as { parent_key: string; citation: string }[];
    expect(row).toEqual({
      parent_key: 'art11',
      citation: 'LC 214/2025, art. 11, I',
    });
  });

  it('builds the chunk set: only wording in force, with context', async () => {
    const [set] = (
      await db.execute(sql`
        select name, strategy, embedding_model, dimensions,
               (select count(*)::int from chunk where chunk_set_id = chunk_set.id) as chunks
        from chunk_set`)
    ).rows as {
      name: string;
      strategy: string;
      embedding_model: string;
      dimensions: number;
      chunks: number;
    }[];
    expect(set).toMatchObject({
      name: 'provision-with-context-v1',
      embedding_model: 'baai/bge-m3',
      dimensions: 1024,
    });
    expect(set.chunks).toBeGreaterThan(3000);

    // Nothing revoked or empty is indexed, and no chunk outgrows the embedding model.
    const [bad] = (
      await db.execute(sql`
        select count(*)::int as n from chunk c
        join provision_version v on v.id = c.provision_version_id
        where v.status <> 'vigente' or v.text = ''`)
    ).rows as { n: number }[];
    expect(bad.n).toBe(0);
    const [size] = (
      await db.execute(sql`select max(token_count)::int as max from chunk`)
    ).rows as { max: number }[];
    expect(size.max).toBeLessThan(8000);

    // A paragraph chunk carries the divisions and the caput above it.
    const [row] = (
      await db.execute(sql`
        select c.content from chunk c
        join provision_version v on v.id = c.provision_version_id
        join provision p on p.id = v.provision_id
        join norm n on n.id = p.norm_id
        where n.short_name = 'LC 214/2025' and p.key = 'art11§9'`)
    ).rows as { content: string }[];
    const lines = row.content.split('\n');
    expect(lines[0]).toMatch(/^LC 214\/2025 \| LIVRO I/);
    expect(lines[0]).toContain('Do Local da Operação');
    expect(lines[1]).toBe('Art. 11. Considera-se local da operação com:');
    expect(lines.at(-1)).toMatch(/^§ 9º Nas aquisições de energia elétrica/);

    // The Portuguese, accent-insensitive search finds it from a plain question.
    const found = (
      await db.execute(sql`
        select c.id from chunk c
        where c.tsv @@ plainto_tsquery('pt_unaccent', 'energia eletrica multilateral')
          and c.content = ${row.content}`)
    ).rows;
    expect(found).toHaveLength(1);
  });

  it('is repeatable: ingesting again replaces the stored norms', async () => {
    const count = async () =>
      (await db.execute(sql`select count(*)::int as n from provision`))
        .rows[0] as { n: number };
    const chunks = async () =>
      (await db.execute(sql`select count(*)::int as n from chunk`)).rows[0] as {
        n: number;
      };
    const before = await count();
    const chunksBefore = await chunks();
    await ingestCorpus(db, './data');
    expect(await count()).toEqual(before);
    expect(await chunks()).toEqual(chunksBefore);
    expect(
      (await db.execute(sql`select count(*)::int as n from norm`)).rows[0],
    ).toEqual({ n: 3 });
  }, 60_000);

  it('refuses a source whose file differs from sources.json', async () => {
    const { loadSource, NORM_SOURCES } = await import('./norm-sources.js');
    expect(() =>
      loadSource('./data', {
        ...NORM_SOURCES[0],
        file: 'raw/does-not-exist.html',
      }),
    ).toThrow();
  });
});
