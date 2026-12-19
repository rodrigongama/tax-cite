import { eq, inArray } from 'drizzle-orm';
import type { PgAsyncDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import {
  chunk,
  chunkSet,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  norm,
  provision,
  provisionVersion,
} from '../db/schema.js';
import {
  CHUNK_STRATEGY,
  DEFAULT_CHUNK_PARAMS,
  chunkProvisions,
} from './chunking.js';
import { type ParsedProvision, parseProvisions } from './legal-structure.js';
import { type LoadedSource, NORM_SOURCES, loadSource } from './norm-sources.js';
import { decodeSource, htmlToParagraphs } from './source-text.js';

type AnyDatabase = PgAsyncDatabase<PgQueryResultHKT>;

/** Rows per INSERT: well under the driver's limit on bound parameters. */
const BATCH_SIZE = 500;

export interface ParsedSource {
  source: LoadedSource;
  provisions: ParsedProvision[];
  warnings: string[];
}

export interface IngestedNorm {
  shortName: string;
  provisions: number;
  articles: number;
  revoked: number;
  vetoed: number;
  chunks: number;
  warnings: number;
}

export function parseSource(source: LoadedSource): ParsedSource {
  const paragraphs = htmlToParagraphs(decodeSource(source.bytes));
  const { provisions, warnings } = parseProvisions(paragraphs, {
    shortName: source.shortName,
  });
  return { source, provisions, warnings };
}

function batches<T>(items: T[]): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    result.push(items.slice(i, i + BATCH_SIZE));
  }
  return result;
}

const normKey = (ref: { kind: string; number: string; year: number }) =>
  `${ref.kind}:${ref.number}/${ref.year}`;

/** Name of the chunk set that ingestion fills. Embeddings are added later. */
export const CHUNK_SET_NAME = `${CHUNK_STRATEGY}-v1`;

/**
 * Replaces the stored copy of each norm with the parsed one, in one transaction.
 * Each provision gets one wording: the one in force in the source. The chunks
 * of the replaced norms are deleted with them and rebuilt, so pass the whole
 * corpus: the chunk set `CHUNK_SET_NAME` is recreated on every call, with no
 * embeddings yet.
 */
export async function ingestParsed(
  db: AnyDatabase,
  parsed: ParsedSource[],
): Promise<IngestedNorm[]> {
  return db.transaction(async (tx) => {
    await tx.delete(norm).where(
      inArray(
        norm.shortName,
        parsed.map((p) => p.source.shortName),
      ),
    );

    await tx.delete(chunkSet).where(eq(chunkSet.name, CHUNK_SET_NAME));
    const [set] = await tx
      .insert(chunkSet)
      .values({
        name: CHUNK_SET_NAME,
        strategy: CHUNK_STRATEGY,
        params: DEFAULT_CHUNK_PARAMS,
        embeddingModel: EMBEDDING_MODEL,
        dimensions: EMBEDDING_DIMENSIONS,
      })
      .returning({ id: chunkSet.id });

    // Insert every norm first so notes can point to any of them.
    const normIds = new Map<string, number>();
    for (const { source } of parsed) {
      const [row] = await tx
        .insert(norm)
        .values({
          shortName: source.shortName,
          kind: source.kind,
          number: source.number,
          year: source.year,
          title: source.title,
          sourceUrl: source.sourceUrl,
          sourceSha256: source.sourceSha256,
          downloadedOn: source.downloadedOn,
        })
        .returning({ id: norm.id });
      normIds.set(normKey(source), row.id);
    }

    const summary: IngestedNorm[] = [];
    for (const { source, provisions, warnings } of parsed) {
      const normId = normIds.get(normKey(source))!;
      const provisionIds = new Map<string, number>();

      // Parents before children: one pass per depth.
      const maxDepth = Math.max(0, ...provisions.map((p) => p.depth));
      for (let depth = 0; depth <= maxDepth; depth++) {
        const level = provisions.filter((p) => p.depth === depth);
        for (const batch of batches(level)) {
          const rows = await tx
            .insert(provision)
            .values(
              batch.map((p) => ({
                normId,
                parentId: p.parentKey
                  ? (provisionIds.get(p.parentKey) ?? null)
                  : null,
                kind: p.kind,
                label: p.label,
                key: p.key,
                position: p.position,
                citation: p.citation,
              })),
            )
            .returning({ id: provision.id, key: provision.key });
          for (const row of rows) provisionIds.set(row.key, row.id);
        }
      }

      const keyById = new Map([...provisionIds].map(([key, id]) => [id, key]));
      const versionIds = new Map<string, number>();
      for (const batch of batches(provisions)) {
        const rows = await tx
          .insert(provisionVersion)
          .values(
            batch.map((p) => ({
              provisionId: provisionIds.get(p.key)!,
              text: p.text,
              status: p.status,
              marker: p.marker,
              amendedByNormId: p.amendedBy
                ? (normIds.get(normKey(p.amendedBy)) ?? null)
                : null,
            })),
          )
          .returning({
            id: provisionVersion.id,
            provisionId: provisionVersion.provisionId,
          });
        for (const row of rows) {
          versionIds.set(keyById.get(row.provisionId)!, row.id);
        }
      }

      const chunks = chunkProvisions(provisions);
      for (const batch of batches(chunks)) {
        await tx.insert(chunk).values(
          batch.map((c) => ({
            chunkSetId: set.id,
            provisionVersionId: versionIds.get(c.provisionKey)!,
            ordinal: c.ordinal,
            content: c.content,
            tokenCount: c.tokenCount,
            metadata: c.metadata,
          })),
        );
      }

      summary.push({
        shortName: source.shortName,
        provisions: provisions.length,
        articles: provisions.filter((p) => p.kind === 'artigo').length,
        revoked: provisions.filter((p) => p.status === 'revogado').length,
        vetoed: provisions.filter((p) => p.status === 'vetado').length,
        chunks: chunks.length,
        warnings: warnings.length,
      });
    }
    return summary;
  });
}

/** Reads, checks, parses and stores every norm of the corpus. */
export async function ingestCorpus(
  db: AnyDatabase,
  dataDir: string,
): Promise<IngestedNorm[]> {
  const parsed = NORM_SOURCES.map((s) => parseSource(loadSource(dataDir, s)));
  return ingestParsed(db, parsed);
}

/** Number of stored provisions of a norm; handy for checks after an ingestion. */
export async function countProvisions(
  db: AnyDatabase,
  shortName: string,
): Promise<number> {
  const rows = await db
    .select({ id: provision.id })
    .from(provision)
    .innerJoin(norm, eq(norm.id, provision.normId))
    .where(eq(norm.shortName, shortName));
  return rows.length;
}
