import { Module } from '@nestjs/common';
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from '../db/schema.js';
import {
  createOpenRouterEmbedder,
  type Embedder,
} from '../embeddings/embedder.js';
import {
  DEFAULT_RERANK_MODEL,
  type Reranker,
  createOpenRouterReranker,
} from './reranker.js';
import { EMBEDDER, RERANKER, RetrievalService } from './retrieval.service.js';

/** The app starts without a key; only a search fails, with a clear message. */
export function createEmbedderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Embedder {
  const apiKey = env.OPENROUTER_API_KEY;
  if (apiKey) return createOpenRouterEmbedder({ apiKey });
  return {
    model: EMBEDDING_MODEL,
    dimensions: EMBEDDING_DIMENSIONS,
    embed: () =>
      Promise.reject(
        new Error('OPENROUTER_API_KEY is not set. Set it in .env.'),
      ),
  };
}

/** Like the embedder: the app starts without a key; only a rerank call fails. */
export function createRerankerFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Reranker {
  const apiKey = env.OPENROUTER_API_KEY;
  const model = env.RERANK_MODEL || DEFAULT_RERANK_MODEL;
  if (apiKey) return createOpenRouterReranker({ apiKey, model });
  return {
    model,
    rerank: () =>
      Promise.reject(
        new Error('OPENROUTER_API_KEY is not set. Set it in .env.'),
      ),
  };
}

@Module({
  providers: [
    { provide: EMBEDDER, useFactory: () => createEmbedderFromEnv() },
    { provide: RERANKER, useFactory: () => createRerankerFromEnv() },
    RetrievalService,
  ],
  exports: [RetrievalService],
})
export class RetrievalModule {}
