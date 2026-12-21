import {
  and,
  asc,
  cosineDistance,
  desc,
  eq,
  isNotNull,
  sql,
} from 'drizzle-orm';
import type { PgAsyncDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import {
  chunk,
  chunkSet,
  norm,
  provision,
  provisionVersion,
  TEXT_SEARCH_CONFIG,
} from '../db/schema.js';
import type { Embedder } from '../embeddings/embedder.js';
import { CHUNK_SET_NAME } from '../ingestion/ingest-norms.js';

type AnyDatabase = PgAsyncDatabase<PgQueryResultHKT>;

export interface SearchHit {
  chunkId: number;
  /** Norm short name and provision key: the id that the eval answer key points to. */
  norm: string;
  provisionKey: string;
  /** What an answer cites: "LC 214/2025, art. 11, § 9º". */
  citation: string;
  /** Chunk text, with its context header. */
  content: string;
  /** True when the chunk holds the whole article, so it also answers for the article's parts. */
  wholeArticle: boolean;
  /**
   * Higher is better; the scale depends on the method: cosine similarity
   * (semantic), ts_rank_cd (keyword) or the fused RRF score (hybrid).
   */
  score: number;
  /** True when the chunk came from a provision the question cites. */
  cited?: boolean;
  /**
   * Set when an article was expanded only in part (it was too long): the
   * paragraphs and items whose full text the source holds, besides the caput.
   */
  covers?: string[];
  /**
   * Set when a source is a whole or partial article: the keys of every
   * provision in force in it, so a provision the answer declares can be
   * checked to exist (the model may join a paragraph and an item that do not
   * go together).
   */
  provisionKeys?: string[];
}

export interface SearchOptions {
  /** How many chunks to return. */
  k?: number;
  chunkSetName?: string;
}

const hitColumns = (score: ReturnType<typeof sql<number>>) => ({
  chunkId: chunk.id,
  norm: norm.shortName,
  provisionKey: provision.key,
  citation: provision.citation,
  content: chunk.content,
  wholeArticle: sql<boolean>`coalesce((${chunk.metadata}->>'wholeArticle')::boolean, false)`,
  score,
});

/** The joins every search needs, from a chunk to its norm. */
function fromChunks(db: AnyDatabase, columns: ReturnType<typeof hitColumns>) {
  return db
    .select(columns)
    .from(chunk)
    .innerJoin(chunkSet, eq(chunkSet.id, chunk.chunkSetId))
    .innerJoin(
      provisionVersion,
      eq(provisionVersion.id, chunk.provisionVersionId),
    )
    .innerJoin(provision, eq(provision.id, provisionVersion.provisionId))
    .innerJoin(norm, eq(norm.id, provision.normId));
}

/** Semantic search with a query vector already computed. */
export async function searchSemanticByEmbedding(
  db: AnyDatabase,
  queryVector: number[],
  options: SearchOptions = {},
): Promise<SearchHit[]> {
  const distance = sql<number>`${cosineDistance(chunk.embedding, queryVector)}`;
  return fromChunks(db, hitColumns(sql<number>`1 - (${distance})`))
    .where(
      and(
        eq(chunkSet.name, options.chunkSetName ?? CHUNK_SET_NAME),
        isNotNull(chunk.embedding),
      ),
    )
    .orderBy(asc(distance), asc(chunk.id))
    .limit(options.k ?? 5);
}

/**
 * Semantic search: embeds the query and returns the `k` closest chunks, nearest
 * first. Chunks without a vector are ignored (run `npm run embed` first).
 */
export async function searchSemantic(
  db: AnyDatabase,
  embedder: Embedder,
  query: string,
  options: SearchOptions = {},
): Promise<SearchHit[]> {
  const [queryVector] = await embedder.embed([requireText(query)]);
  return searchSemanticByEmbedding(db, queryVector, options);
}

/**
 * Keyword search with PostgreSQL full-text search over `chunk.tsv`
 * (Portuguese stemming, accents ignored). The question's words are joined
 * with OR, so a chunk needs only some of them; ts_rank_cd orders the matches,
 * normalized by document length. This is not BM25: Postgres has no IDF or
 * term-frequency saturation built in.
 */
export async function searchByKeywords(
  db: AnyDatabase,
  query: string,
  options: SearchOptions = {},
): Promise<SearchHit[]> {
  const tsquery = sql`replace(plainto_tsquery(${TEXT_SEARCH_CONFIG}::regconfig, ${requireText(query)})::text, '&', '|')::tsquery`;
  const rank = sql<number>`ts_rank_cd(${chunk.tsv}, ${tsquery}, 1)`;
  return fromChunks(db, hitColumns(rank))
    .where(
      and(
        eq(chunkSet.name, options.chunkSetName ?? CHUNK_SET_NAME),
        sql`${chunk.tsv} @@ ${tsquery}`,
      ),
    )
    .orderBy(desc(rank), asc(chunk.id))
    .limit(options.k ?? 5);
}

function requireText(query: string): string {
  const text = query.trim();
  if (!text) throw new Error('The query is empty.');
  return text;
}
