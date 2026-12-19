import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from '../db/schema.js';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

/** Turns texts into vectors, one vector per text, in the same order. */
export interface Embedder {
  readonly model: string;
  readonly dimensions: number;
  embed(texts: string[]): Promise<number[][]>;
}

export interface OpenRouterEmbedderOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  dimensions?: number;
  /** Retries after a rate limit (429) or a server error (5xx). */
  maxRetries?: number;
  /** Wait before the first retry; doubles on each one. */
  retryDelayMs?: number;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

interface EmbeddingsResponse {
  data?: Array<{ index: number; embedding: number[] }>;
  error?: { message?: string };
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Embeddings through OpenRouter (`POST /embeddings`, OpenAI format).
 * Send only public legislation or sample documents through it.
 */
export function createOpenRouterEmbedder(
  options: OpenRouterEmbedderOptions,
): Embedder {
  const baseUrl = options.baseUrl ?? OPENROUTER_BASE_URL;
  const model = options.model ?? EMBEDDING_MODEL;
  const dimensions = options.dimensions ?? EMBEDDING_DIMENSIONS;
  const maxRetries = options.maxRetries ?? 4;
  const retryDelayMs = options.retryDelayMs ?? 1000;
  const fetchFn = options.fetchFn ?? fetch;
  const sleep = options.sleep ?? wait;

  const retryable = (status: number) => status === 429 || status >= 500;

  return {
    model,
    dimensions,
    async embed(texts) {
      if (texts.length === 0) return [];

      for (let attempt = 0; ; attempt++) {
        const response = await fetchFn(`${baseUrl}/embeddings`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            input: texts,
            encoding_format: 'float',
          }),
        });

        if (!response.ok) {
          if (retryable(response.status) && attempt < maxRetries) {
            await sleep(retryDelayMs * 2 ** attempt);
            continue;
          }
          const detail = (await response.text()).slice(0, 300);
          throw new Error(
            `Embeddings request failed: HTTP ${response.status} ${detail}`,
          );
        }

        const body = (await response.json()) as EmbeddingsResponse;
        const rows = body.data;
        // Some providers answer 200 with an error body and no data.
        if (!rows) {
          throw new Error(
            `Embeddings response without data: ${body.error?.message ?? 'unknown error'}`,
          );
        }
        if (rows.length !== texts.length) {
          throw new Error(
            `Expected ${texts.length} embeddings, got ${rows.length}`,
          );
        }
        const vectors = [...rows]
          .sort((a, b) => a.index - b.index)
          .map((r) => r.embedding);
        for (const v of vectors) {
          if (v.length !== dimensions) {
            throw new Error(
              `Expected ${dimensions} dimensions from ${model}, got ${v.length}`,
            );
          }
        }
        return vectors;
      }
    },
  };
}
