import { Inject, Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import type { Database } from '../db/database.js';
import type { Embedder } from '../embeddings/embedder.js';
import { expandToArticles } from './article-expansion.js';
import type { ResolvedCitation } from './citation-lookup.js';
import {
  type RetrieveAllResult,
  type SearchMethod,
  rerankedOrFallback,
  retrieve,
  retrieveAll,
} from './hybrid-search.js';
import type { Reranker } from './reranker.js';
import type { SearchHit } from './search-methods.js';

/** Injection token for the model that embeds queries. */
export const EMBEDDER = Symbol('EMBEDDER');
/** Injection token for the reranker. */
export const RERANKER = Symbol('RERANKER');

/**
 * The one place that finds sources for a question. The CLI, the retrieval eval
 * and (later) the answer endpoint all call it, so new retrieval steps go in
 * here too.
 */
@Injectable()
export class RetrievalService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Inject(EMBEDDER) private readonly embedder: Embedder,
    @Inject(RERANKER) readonly reranker: Reranker,
  ) {}

  /**
   * Default `rerank`: the provisions the question cites, looked up directly
   * and kept first, then the top 40 semantic candidates in the reranker's
   * order (recall@5 0.95 on 118 questions, against 0.87 without the reranker).
   * Falls back to `routed` if the reranker fails.
   */
  search(
    query: string,
    k = 5,
    method: SearchMethod = 'rerank',
  ): Promise<SearchHit[]> {
    return retrieve(this.db, this.embedder, query, method, {
      k,
      reranker: this.reranker,
    });
  }

  /**
   * Sources for an answer: the chunks and what happened to each citation
   * (found, revoked, not found, ambiguous), which the answer must report.
   */
  async retrieve(
    query: string,
    k = 5,
  ): Promise<{ hits: SearchHit[]; citations: ResolvedCitation[] }> {
    const all = await retrieveAll(this.db, this.embedder, query, {
      k,
      reranker: this.reranker,
    });
    return { hits: rerankedOrFallback(all), citations: all.citations };
  }

  /**
   * The articles the chunks came from, whole when they fit (see
   * `expandToArticles`), at most `maxSources` of them.
   */
  expandToArticles(
    hits: SearchHit[],
    maxSources: number,
  ): Promise<SearchHit[]> {
    return expandToArticles(this.db, hits, { maxSources });
  }

  /** Every method for one question, with a single embedding call. */
  searchAll(
    query: string,
    k = 5,
    options: { rerank?: boolean } = {},
  ): Promise<RetrieveAllResult> {
    return retrieveAll(this.db, this.embedder, query, {
      k,
      reranker: options.rerank ? this.reranker : undefined,
    });
  }
}
