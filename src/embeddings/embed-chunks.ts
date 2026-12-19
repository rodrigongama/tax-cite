import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { PgAsyncDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { chunk, chunkSet } from '../db/schema.js';
import { CHUNK_SET_NAME } from '../ingestion/ingest-norms.js';
import type { Embedder } from './embedder.js';

type AnyDatabase = PgAsyncDatabase<PgQueryResultHKT>;

export interface EmbedOptions {
  chunkSetName?: string;
  /** Chunks per request. Chunks are short (under ~500 tokens), so 32 is far from any limit. */
  batchSize?: number;
  /** Stop after this many chunks (to try the command cheaply first). */
  limit?: number;
  onBatch?: (done: number, remaining: number) => void;
}

export interface EmbedSummary {
  chunkSet: string;
  model: string;
  embedded: number;
  /** Chunks of the set that still have no vector. */
  remaining: number;
}

const countMissing = async (db: AnyDatabase, chunkSetId: number) => {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(chunk)
    .where(and(eq(chunk.chunkSetId, chunkSetId), isNull(chunk.embedding)));
  return row.n;
};

/**
 * Fills `chunk.embedding` for the chunks of a set that have none, in batches.
 * Safe to run again: it only touches chunks still empty, so a run that stopped
 * (network, rate limit, Ctrl+C) continues where it left off.
 */
export async function embedChunks(
  db: AnyDatabase,
  embedder: Embedder,
  options: EmbedOptions = {},
): Promise<EmbedSummary> {
  const name = options.chunkSetName ?? CHUNK_SET_NAME;
  const batchSize = options.batchSize ?? 32;

  const [set] = await db.select().from(chunkSet).where(eq(chunkSet.name, name));
  if (!set) {
    throw new Error(
      `Chunk set "${name}" not found. Run \`npm run ingest\` first.`,
    );
  }
  // The column holds one model's vectors. Mixing models would make distances meaningless.
  if (
    set.embeddingModel !== embedder.model ||
    set.dimensions !== embedder.dimensions
  ) {
    throw new Error(
      `Chunk set "${name}" expects ${set.embeddingModel} (${set.dimensions} dims), ` +
        `but the embedder is ${embedder.model} (${embedder.dimensions} dims).`,
    );
  }

  let embedded = 0;
  while (options.limit === undefined || embedded < options.limit) {
    const take = Math.min(batchSize, (options.limit ?? Infinity) - embedded);
    const rows = await db
      .select({ id: chunk.id, content: chunk.content })
      .from(chunk)
      .where(and(eq(chunk.chunkSetId, set.id), isNull(chunk.embedding)))
      .orderBy(asc(chunk.id))
      .limit(take);
    if (rows.length === 0) break;

    const vectors = await embedder.embed(rows.map((r) => r.content));

    await db.transaction(async (tx) => {
      for (const [i, row] of rows.entries()) {
        await tx
          .update(chunk)
          .set({ embedding: vectors[i] })
          .where(eq(chunk.id, row.id));
      }
    });

    embedded += rows.length;
    options.onBatch?.(embedded, await countMissing(db, set.id));
  }

  return {
    chunkSet: name,
    model: embedder.model,
    embedded,
    remaining: await countMissing(db, set.id),
  };
}
