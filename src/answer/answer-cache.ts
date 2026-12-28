import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable } from '@nestjs/common';
import type { Cache } from 'cache-manager';
import { ANSWER_PROMPT } from './answer-prompt.js';
import type { AnswerResult, AnswerStatus } from './answer.service.js';

/** How long an answer is served from the cache. */
export const ANSWER_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** Most answers kept; the least recently used go first. */
export const ANSWER_CACHE_SIZE = 500;

/** Results worth keeping: the model's own. The rest are cheap rules before it. */
const CACHED: readonly AnswerStatus[] = ['answered', 'refused'];

/**
 * The version of the corpus the answers came from: a hash of the sources'
 * SHA-256 in data/sources.json, which `npm run ingest` checks. A new law or
 * a new version of one changes it, and so every key.
 */
export function corpusVersion(dir = join(process.cwd(), 'data')): string {
  const path = join(dir, 'sources.json');
  if (!existsSync(path)) return 'unknown';
  return createHash('sha256')
    .update(readFileSync(path))
    .digest('hex')
    .slice(0, 12);
}

/** One spelling per question: case, spaces and Unicode form do not matter. */
export function normalizeQuestion(question: string): string {
  return question.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Answers to public questions, kept so the same question asked again (the
 * demo's examples, above all) costs no model call. Only for callers without
 * a key: a client's question may hold its own data and is never stored. The
 * key holds everything that changes the answer: the question, the model, the
 * context mode, the prompt's version and the corpus.
 */
@Injectable()
export class AnswerCache {
  private readonly corpus = corpusVersion();

  constructor(@Inject(CACHE_MANAGER) private readonly cache: Cache) {}

  key(question: string, model: string, context: string): string {
    const parts = [
      normalizeQuestion(question),
      model,
      context,
      ANSWER_PROMPT.version,
      this.corpus,
    ];
    return `answer:${createHash('sha256').update(parts.join('\0')).digest('hex')}`;
  }

  async get(key: string): Promise<AnswerResult | undefined> {
    return (await this.cache.get<AnswerResult>(key)) ?? undefined;
  }

  async set(key: string, result: AnswerResult): Promise<void> {
    if (!CACHED.includes(result.status)) return;
    await this.cache.set(key, result, ANSWER_CACHE_TTL_MS);
  }
}
