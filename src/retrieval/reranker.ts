import { OPENROUTER_BASE_URL } from '../embeddings/embedder.js';
import type { SearchHit } from './search-methods.js';

/** Default rerank model: lowest price per token on OpenRouter, 32K context. Override with RERANK_MODEL. */
export const DEFAULT_RERANK_MODEL = 'cohere/rerank-5-fast';

/** Scores documents against a query; returns them best first. */
export interface Reranker {
  readonly model: string;
  rerank(
    query: string,
    documents: string[],
  ): Promise<Array<{ index: number; score: number }>>;
}

export interface OpenRouterRerankerOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  /** Retries after a rate limit (429) or a server error (5xx). */
  maxRetries?: number;
  retryDelayMs?: number;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

interface RerankResponse {
  results?: Array<{ index: number; relevance_score: number }>;
  error?: { message?: string };
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * A cross-encoder reranker through OpenRouter (`POST /rerank`). It reads the
 * question and each candidate together, which a vector comparison cannot do.
 * Send only public legislation through it.
 */
export function createOpenRouterReranker(
  options: OpenRouterRerankerOptions,
): Reranker {
  const model = options.model ?? DEFAULT_RERANK_MODEL;
  const baseUrl = options.baseUrl ?? OPENROUTER_BASE_URL;
  const maxRetries = options.maxRetries ?? 4;
  const retryDelayMs = options.retryDelayMs ?? 1000;
  const fetchFn = options.fetchFn ?? fetch;
  const sleep = options.sleep ?? wait;

  return {
    model,
    async rerank(query, documents) {
      if (documents.length === 0) return [];
      for (let attempt = 0; ; attempt++) {
        const response = await fetchFn(`${baseUrl}/rerank`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ model, query, documents }),
        });
        if (!response.ok) {
          const retryable = response.status === 429 || response.status >= 500;
          if (retryable && attempt < maxRetries) {
            await sleep(retryDelayMs * 2 ** attempt);
            continue;
          }
          const detail = (await response.text()).slice(0, 300);
          throw new Error(
            `Rerank request failed: HTTP ${response.status} ${detail}`,
          );
        }
        const body = (await response.json()) as RerankResponse;
        if (!body.results) {
          throw new Error(
            `Rerank response without results: ${body.error?.message ?? 'unknown error'}`,
          );
        }
        for (const r of body.results) {
          if (
            !Number.isInteger(r.index) ||
            r.index < 0 ||
            r.index >= documents.length
          ) {
            throw new Error(`Rerank result points to document ${r.index}`);
          }
        }
        return body.results
          .map((r) => ({ index: r.index, score: r.relevance_score }))
          .sort((a, b) => b.score - a.score);
      }
    },
  };
}

/** Candidates in the reranker's order, with its score. Unscored candidates go last. */
export async function rerankHits(
  reranker: Reranker,
  query: string,
  candidates: SearchHit[],
): Promise<SearchHit[]> {
  const ranked = await reranker.rerank(
    query,
    candidates.map((h) => h.content),
  );
  const seen = new Set(ranked.map((r) => r.index));
  return [
    ...ranked.map((r) => ({ ...candidates[r.index], score: r.score })),
    ...candidates.filter((_, i) => !seen.has(i)),
  ];
}

/** Each chunk once, in order of first appearance. */
export function unionHits(...lists: SearchHit[][]): SearchHit[] {
  const seen = new Set<number>();
  return lists
    .flat()
    .filter((h) => !seen.has(h.chunkId) && seen.add(h.chunkId));
}
