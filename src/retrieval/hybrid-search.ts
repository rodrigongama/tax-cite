import type { PgAsyncDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import type { Embedder } from '../embeddings/embedder.js';
import {
  type ResolvedCitation,
  mergeCited,
  resolveCitations,
} from './citation-lookup.js';
import { extractCitations } from './citations.js';
import { type Reranker, rerankHits } from './reranker.js';
import {
  type SearchHit,
  searchSemanticByEmbedding,
  searchByKeywords,
} from './search-methods.js';

type AnyDatabase = PgAsyncDatabase<PgQueryResultHKT>;

export const SEARCH_METHODS = [
  'routed',
  'semantic',
  'keyword',
  'hybrid',
  'rerank',
] as const;
export type SearchMethod = (typeof SEARCH_METHODS)[number];

export interface FusionOptions {
  /** RRF constant: larger values flatten the gap between ranks. 60 is the usual value. */
  rrfK?: number;
  /** Weight of each list, in the order given (default 1 each). */
  weights?: number[];
}

/**
 * Reciprocal Rank Fusion: each list adds weight / (rrfK + rank) to a chunk.
 * Only ranks matter, so scores on different scales (cosine, ts_rank) combine
 * without normalization.
 */
export function fuseRrf(
  lists: SearchHit[][],
  options: FusionOptions = {},
): SearchHit[] {
  const rrfK = options.rrfK ?? 60;
  const fused = new Map<number, SearchHit>();
  lists.forEach((list, li) => {
    const weight = options.weights?.[li] ?? 1;
    list.forEach((hit, i) => {
      const add = weight / (rrfK + i + 1);
      const seen = fused.get(hit.chunkId);
      fused.set(
        hit.chunkId,
        seen ? { ...seen, score: seen.score + add } : { ...hit, score: add },
      );
    });
  });
  return [...fused.values()].sort(
    (a, b) => b.score - a.score || a.chunkId - b.chunkId,
  );
}

/**
 * Semantic candidates sent to the reranker. Measured on the 118 questions
 * of answer key v4: 20 → recall@5 0.93, 40 → 0.95, 60 → 0.93. Fewer lose
 * plain-language questions whose answer the semantic search ranks 21st–40th;
 * more give the reranker distractors. Rerank time p50: 580, 703, 739 ms.
 */
export const DEFAULT_RERANK_CANDIDATES = 40;

export interface RetrieveOptions extends FusionOptions {
  k?: number;
  /**
   * How many chunks semantic (and keyword) search fetch. Default: the rerank
   * pool, so nothing is fetched that no step uses.
   */
  candidates?: number;
  /** Semantic candidates sent to the reranker (default 40). */
  rerankCandidates?: number;
  /**
   * Also run keyword search and the hybrid fusion. Default false: neither is
   * used (answer key v4: recall@5 0.42 and 0.69 against 0.80 for semantic; README,
   * "Design decisions"). Only `npm run search --method keyword|hybrid` asks.
   */
  keyword?: boolean;
  /** Without it, `rerank` is not computed. */
  reranker?: Reranker;
  chunkSetName?: string;
}

export type RetrieveAllResult = Record<
  Exclude<SearchMethod, 'rerank'>,
  SearchHit[]
> & {
  /** Only when a reranker is given and the call succeeded. */
  rerank?: SearchHit[];
  /** Why the reranker failed, when it did; `routed` is the fallback. */
  rerankError?: string;
  /** Provisions the question cites, with their status (routed method). */
  citations: ResolvedCitation[];
  /** Chunks of the cited provisions, before merging. */
  cited: SearchHit[];
  /** The full candidate lists, before cutting to k. `keyword` is empty unless asked for. */
  candidates: { semantic: SearchHit[]; keyword: SearchHit[] };
  /** Milliseconds per stage, to watch what each step costs in latency. */
  timings: RetrievalTimings;
};

export interface RetrievalTimings {
  /** Embedding the question (one API call). */
  embedMs: number;
  /** Semantic search and citation lookup (and keyword search, if asked), in parallel. */
  searchMs: number;
  /** The rerank API call, when there is one. */
  rerankMs?: number;
  totalMs: number;
}

/**
 * Runs the methods with one embedding call and returns the top `k` of each.
 * `routed` is semantic search plus the provisions the question cites, looked
 * up directly and put first. Keyword search and `hybrid` run only with
 * `keyword: true` (`npm run search`); otherwise they are empty.
 */
export async function retrieveAll(
  db: AnyDatabase,
  embedder: Embedder,
  query: string,
  options: RetrieveOptions = {},
): Promise<RetrieveAllResult> {
  const k = options.k ?? 5;
  const pool = options.rerankCandidates ?? DEFAULT_RERANK_CANDIDATES;
  const candidates = Math.max(options.candidates ?? pool, k);
  const text = query.trim();
  if (!text) throw new Error('The query is empty.');

  const started = performance.now();
  const [queryVector] = await embedder.embed([text]);
  const embedded = performance.now();
  const opts = { k: candidates, chunkSetName: options.chunkSetName };
  const [semantic, keyword, cited] = await Promise.all([
    searchSemanticByEmbedding(db, queryVector, opts),
    options.keyword ? searchByKeywords(db, text, opts) : Promise.resolve([]),
    resolveCitations(db, text, extractCitations(text), {
      queryVector,
      chunkSetName: options.chunkSetName,
    }),
  ]);
  const searched = performance.now();
  // Default pipeline: cited provisions first, then the reranker's order of the
  // top semantic candidates. Keyword candidates are left out: in the
  // retrieval eval they took slots from semantic results the reranker would have used.
  let rerank: SearchHit[] | undefined;
  let rerankError: string | undefined;
  let rerankMs: number | undefined;
  if (options.reranker) {
    const rerankStart = performance.now();
    try {
      rerank = mergeCited(
        cited.hits,
        await rerankHits(options.reranker, text, semantic.slice(0, pool)),
        k,
      );
    } catch (error) {
      rerankError = error instanceof Error ? error.message : String(error);
    }
    rerankMs = performance.now() - rerankStart;
  }
  const timings: RetrievalTimings = {
    embedMs: embedded - started,
    searchMs: searched - embedded,
    rerankMs,
    totalMs: performance.now() - started,
  };
  return {
    timings,
    rerankError,
    citations: cited.citations,
    cited: cited.hits,
    candidates: { semantic, keyword },
    rerank,
    routed: mergeCited(cited.hits, semantic, k),
    semantic: semantic.slice(0, k),
    keyword: keyword.slice(0, k),
    hybrid: options.keyword
      ? fuseRrf([semantic, keyword], options).slice(0, k)
      : [],
  };
}

/** One method. Keyword search alone needs no embedding call. */
export async function retrieve(
  db: AnyDatabase,
  embedder: Embedder,
  query: string,
  method: SearchMethod,
  options: RetrieveOptions = {},
): Promise<SearchHit[]> {
  if (method === 'keyword') return searchByKeywords(db, query, options);
  if (method === 'rerank' && !options.reranker) {
    throw new Error('The rerank method needs a reranker.');
  }
  const all = await retrieveAll(db, embedder, query, {
    ...options,
    keyword: method === 'hybrid',
  });
  if (method === 'rerank') return rerankedOrFallback(all);
  return all[method];
}

/**
 * The reranked list, or `routed` (cited + semantic) when the reranker failed,
 * so a reranker outage degrades the ranking instead of breaking retrieval.
 */
export function rerankedOrFallback(all: RetrieveAllResult): SearchHit[] {
  if (all.rerank) return all.rerank;
  console.warn(`Reranker failed, using routed results: ${all.rerankError}`);
  return all.routed;
}
