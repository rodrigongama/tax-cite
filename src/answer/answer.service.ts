import { Inject, Injectable, Optional } from '@nestjs/common';
import { LlmGateway } from '../llm/llm-gateway.js';
import type { ResolvedCitation } from '../retrieval/citation-lookup.js';
import { extractCitations } from '../retrieval/citations.js';
import { articleKey } from '../retrieval/provision-keys.js';
import { RetrievalService } from '../retrieval/retrieval.service.js';
import type { SearchHit } from '../retrieval/search-methods.js';
import { AnswerCache } from './answer-cache.js';
import {
  ANSWER_PROMPT,
  buildAnswerPrompt,
  sourceId,
  statusSources,
} from './answer-prompt.js';
import { type ModelAnswer, modelAnswerSchema } from './answer-schema.js';

/** Model that writes the answer. Override with ANSWER_MODEL. */
export const DEFAULT_ANSWER_MODEL = 'deepseek-v4-flash';
export const ANSWER_MODEL = Symbol('ANSWER_MODEL');
/** Sources given to the model (chunks, or articles with ANSWER_CONTEXT=article). */
export const ANSWER_SOURCES = 6;

/**
 * What the model reads: the retrieved chunks, or the articles they came from
 * ("small to big": search small, read big). Override with ANSWER_CONTEXT.
 */
export type AnswerContext = 'chunk' | 'article';
export const ANSWER_CONTEXTS: readonly AnswerContext[] = ['chunk', 'article'];
/**
 * Articles by default: on 133 cases they cut false refusals from 7 to 2 and
 * raised citation accuracy from 0.88 to 0.93, for 28% more input tokens.
 */
export const DEFAULT_ANSWER_CONTEXT: AnswerContext = 'article';
export const ANSWER_CONTEXT = Symbol('ANSWER_CONTEXT');
/** Chunks retrieved before they are grouped into ANSWER_SOURCES articles. */
export const ARTICLE_CANDIDATES = 10;

export type AnswerStatus = 'answered' | 'refused' | 'clarify';

export interface AnswerSource {
  id: string;
  /** "LC 214/2025, art. 11, § 9º" */
  citation: string;
  norm: string;
  provisionKey: string;
  /** The question cited this provision. */
  cited: boolean;
  /** The chunk holds the whole article (it also answers for its parts). */
  wholeArticle: boolean;
  /** Paragraphs and items held in full by an article given in part. */
  covers?: string[];
  /** The text the model read, with its context header. */
  content: string;
}

export interface AnswerProvision {
  /** As the model wrote it: "LC 214/2025, art. 26, IV". */
  raw: string;
  norm: string;
  /** "art26-IV" */
  key: string;
}

export interface AnswerUsage {
  retrievalMs: number;
  /** Model call, when there was one. */
  modelMs?: number;
  /** Streaming only: from the question to the first piece of the answer text. */
  firstTextMs?: number;
  /** US$, as reported by the provider. */
  cost?: number;
  inputTokens?: number;
  outputTokens?: number;
  /** Part of outputTokens spent reasoning. */
  reasoningTokens?: number;
}

export interface AnswerResult {
  status: AnswerStatus;
  /** The answer, the refusal or the clarifying question, in Portuguese. */
  text: string;
  /** Sources the answer relies on (only valid ids, mapped to provisions). */
  sources: AnswerSource[];
  /** What happened to each provision the question cited. */
  citations: ResolvedCitation[];
  refusalReason?: string;
  /** Norms to choose from when status is clarify. */
  candidates?: string[];
  /** Set when the model was called. */
  model?: string;
  /** Source ids the model wrote that do not exist (dropped). */
  invalidSourceIds?: string[];
  /**
   * The exact provisions the answer relies on, as the model declared them,
   * kept only when they belong to an article among the sources it used.
   */
  provisions?: AnswerProvision[];
  /** Declared provisions that could not be read or are outside the sources used (dropped). */
  invalidProvisions?: string[];
  usage?: AnswerUsage;
  /** Served from the cache of public answers: no model call this time. */
  cached?: true;
}

/** How a caller asks for an answer. */
export interface AnswerOptions {
  /**
   * Read and write the cache of public answers. Only for a question with no
   * client data (a caller without a key); evals leave it off to measure.
   */
  cache?: boolean;
}

/** What `answerStream` yields, in this order (the first two are skipped when the model is not called). */
export type AnswerStreamEvent =
  /** Every source the model reads; the final result keeps only the ones it used. */
  | { type: 'sources'; sources: AnswerSource[] }
  /** More text of the answer. Provisional: the result may replace it. */
  | { type: 'delta'; text: string }
  /** Forget the text so far; the model is trying again. */
  | { type: 'reset' }
  /** Same as `answer()` returns. Always the last event. */
  | { type: 'result'; result: AnswerResult };

function toAnswerSource(id: string, hit: SearchHit): AnswerSource {
  return {
    id,
    citation: hit.citation,
    norm: hit.norm,
    provisionKey: hit.provisionKey,
    cited: hit.cited === true,
    wholeArticle: hit.wholeArticle,
    ...(hit.covers ? { covers: hit.covers } : {}),
    content: hit.content,
  };
}

/** Every answer is a draft for review, as the product promises. */
export const REVIEW_NOTE =
  'Resposta preliminar gerada a partir da legislação; revise antes de usar em um parecer.';

const NO_EVIDENCE =
  'Não encontrei nos textos do CTN, da LC 214/2025 e da LC 227/2026 base legal para responder com segurança.';

/**
 * Question in, cited answer or refusal out. Deterministic rules run before the
 * model (ambiguous, revoked or missing citations; nothing retrieved) and after
 * it (only real source ids count; an answer with no valid source is refused).
 */
@Injectable()
export class AnswerService {
  constructor(
    private readonly retrieval: RetrievalService,
    private readonly gateway: LlmGateway,
    @Inject(ANSWER_MODEL) private readonly model: string,
    @Optional()
    @Inject(ANSWER_CONTEXT)
    readonly context: AnswerContext = DEFAULT_ANSWER_CONTEXT,
    @Optional() private readonly cache?: AnswerCache,
  ) {}

  answer(question: string, options: AnswerOptions = {}): Promise<AnswerResult> {
    return this.gateway.span('answer', async () => {
      const key = this.cacheKey(question, options);
      const hit = key && (await this.fromCache(key));
      if (hit) return hit;
      const result = await this.answerNow(question);
      if (key) await this.cache!.set(key, result);
      return result;
    });
  }

  private cacheKey(question: string, options: AnswerOptions) {
    return options.cache && this.cache
      ? this.cache.key(question, this.model, this.context)
      : undefined;
  }

  /** A cached answer, marked as such and with nothing spent this time. */
  private async fromCache(key: string): Promise<AnswerResult | undefined> {
    const hit = await this.cache!.get(key);
    return hit && { ...hit, cached: true, usage: { retrievalMs: 0, cost: 0 } };
  }

  private async answerNow(question: string): Promise<AnswerResult> {
    const prepared = await this.prepare(question);
    if (prepared.early) return prepared.early;
    const { text, hits, citations, retrievalMs } = prepared;

    const { data, record } = await this.gateway.generateStructured(
      this.model,
      buildAnswerPrompt(text, hits, citations),
      modelAnswerSchema,
      { prompt: ANSWER_PROMPT },
    );
    return {
      ...this.checkModelAnswer(data, hits, citations),
      usage: {
        retrievalMs,
        modelMs: record.ms,
        cost: record.cost,
        inputTokens: record.inputTokens,
        outputTokens: record.outputTokens,
        reasoningTokens: record.reasoningTokens,
      },
    };
  }

  /**
   * The same answer as `answer()`, told as it happens: the sources as soon as
   * they are read, then the text as the model writes it, then the checked
   * result. The text shown while streaming is provisional, because the checks
   * can drop invalid sources or turn the answer into a refusal.
   */
  async *answerStream(
    question: string,
    signal?: AbortSignal,
    options: AnswerOptions = {},
  ): AsyncGenerator<AnswerStreamEvent> {
    const key = this.cacheKey(question, options);
    const hit = key && (await this.fromCache(key));
    if (hit) {
      // The same events a fresh answer sends, at once.
      yield { type: 'sources', sources: hit.sources };
      yield { type: 'delta', text: hit.text };
      yield { type: 'result', result: hit };
      return;
    }
    for await (const event of this.streamNow(question, signal)) {
      if (event.type === 'result' && key) {
        await this.cache!.set(key, event.result);
      }
      yield event;
    }
  }

  private async *streamNow(
    question: string,
    signal?: AbortSignal,
  ): AsyncGenerator<AnswerStreamEvent> {
    const started = performance.now();
    const prepared = await this.prepare(question);
    if (prepared.early) {
      yield { type: 'result', result: prepared.early };
      return;
    }
    const { text, hits, citations, retrievalMs } = prepared;
    yield {
      type: 'sources',
      sources: hits.map((hit, i) => toAnswerSource(sourceId(i), hit)),
    };

    let sent = '';
    let firstTextMs: number | undefined;
    for await (const event of this.gateway.streamStructured(
      this.model,
      buildAnswerPrompt(text, hits, citations),
      modelAnswerSchema,
      { signal, prompt: ANSWER_PROMPT },
    )) {
      if (event.type === 'partial') {
        const answer = event.partial.answer;
        // Partial JSON can briefly end mid-escape; only forward real growth.
        if (
          typeof answer === 'string' &&
          answer.length > sent.length &&
          answer.startsWith(sent)
        ) {
          firstTextMs ??= performance.now() - started;
          yield { type: 'delta', text: answer.slice(sent.length) };
          sent = answer;
        }
      } else if (event.type === 'reset') {
        sent = '';
        firstTextMs = undefined;
        yield { type: 'reset' };
      } else {
        const { data, record } = event.result;
        yield {
          type: 'result',
          result: {
            ...this.checkModelAnswer(data, hits, citations),
            usage: {
              retrievalMs,
              modelMs: record.ms,
              ...(firstTextMs === undefined ? {} : { firstTextMs }),
              cost: record.cost,
              inputTokens: record.inputTokens,
              outputTokens: record.outputTokens,
              reasoningTokens: record.reasoningTokens,
            },
          },
        };
      }
    }
  }

  /** Retrieval and the checks that need no model, shared by `answer` and `answerStream`. */
  private async prepare(question: string): Promise<
    | { early: AnswerResult }
    | {
        early?: undefined;
        text: string;
        hits: SearchHit[];
        citations: ResolvedCitation[];
        retrievalMs: number;
      }
  > {
    const text = question.trim();
    if (!text) throw new Error('The question is empty.');
    const started = performance.now();
    const byArticle = this.context === 'article';
    const retrieved = await this.gateway.span('retrieval', () =>
      this.retrieval.retrieve(
        text,
        byArticle ? ARTICLE_CANDIDATES : ANSWER_SOURCES,
      ),
    );
    const { citations } = retrieved;

    const early = this.beforeModel(retrieved.hits, citations);
    if (early) {
      return {
        early: {
          ...early,
          usage: { retrievalMs: performance.now() - started },
        },
      };
    }

    const read = byArticle
      ? await this.retrieval.expandToArticles(retrieved.hits, ANSWER_SOURCES)
      : retrieved.hits;
    const retrievalMs = performance.now() - started;
    // Revoked or vetoed provisions the question cites come first, as sources.
    const hits = [...statusSources(citations), ...read];
    return { text, hits, citations, retrievalMs };
  }

  /** Cases decided without the model. */
  beforeModel(
    hits: SearchHit[],
    citations: ResolvedCitation[],
  ): AnswerResult | undefined {
    const ambiguous = citations.find((c) => c.status === 'ambiguous');
    if (ambiguous) {
      const names = [...(ambiguous.candidates ?? [])].sort();
      return {
        status: 'clarify',
        text: `O ${ambiguous.raw} existe em mais de uma lei (${names.join(', ')}). De qual delas você está falando?`,
        sources: [],
        citations,
        candidates: names,
      };
    }

    if (hits.length > 0) return undefined;

    // Nothing to read: report what the citations say, or refuse.
    const gone = citations.filter(
      (c) => c.status === 'revogado' || c.status === 'vetado',
    );
    if (gone.length > 0) {
      return {
        status: 'answered',
        text: gone
          .map(
            (c) =>
              `O ${c.raw} da ${c.resolvedNorm} está ${c.status === 'vetado' ? 'vetado' : 'revogado'} e não tem redação em vigor${c.marker ? ` ${c.marker}` : ''}.`,
          )
          .join(' '),
        sources: [],
        citations,
      };
    }
    const missing = citations.filter((c) => c.status === 'not_found');
    return {
      status: 'refused',
      text:
        missing.length > 0
          ? `Não encontrei ${missing.map((c) => `o ${c.raw}${c.norm ? ` do ${c.norm}` : ''}`).join(' nem ')} nos textos disponíveis.`
          : NO_EVIDENCE,
      sources: [],
      citations,
      refusalReason: missing.length > 0 ? 'citation_not_found' : 'no_sources',
    };
  }

  /**
   * The declared provisions that the regex can read and that belong to an
   * article among the sources used. A provision outside them was not read by
   * the model, so it is dropped and reported. When a source lists the
   * provisions of its article (`provisionKeys`), the declared one must be
   * among them: "art. 26, § 1º, VI" is dropped, since § 1º of art. 26 stops
   * at item V. This catches provisions that do not exist, not a real one cited
   * by mistake. Text in parentheses is a note ("revogado pela LC 227/2026"),
   * not part of the citation, so it is ignored.
   */
  checkProvisions(
    declared: string[],
    used: SearchHit[],
  ): { provisions: AnswerProvision[]; invalid: string[] } {
    const provisions: AnswerProvision[] = [];
    const invalid: string[] = [];
    const norms = [...new Set(used.map((h) => h.norm))];
    for (const raw of declared) {
      const found = extractCitations(raw.replace(/\([^)]*\)/g, ' '))
        .map((c) => ({
          norm: c.norm ?? (norms.length === 1 ? norms[0] : null),
          key: c.key,
        }))
        .filter(
          (c): c is { norm: string; key: string } =>
            c.norm !== null &&
            used.some(
              (h) =>
                h.norm === c.norm &&
                (h.provisionKeys
                  ? h.provisionKeys.includes(c.key)
                  : articleKey(h.provisionKey) === articleKey(c.key)),
            ),
        );
      if (found.length === 0) invalid.push(raw);
      for (const c of found) {
        if (!provisions.some((p) => p.norm === c.norm && p.key === c.key)) {
          provisions.push({ raw, ...c });
        }
      }
    }
    return { provisions, invalid };
  }

  /** Keeps only source ids that exist; an answer without any becomes a refusal. */
  checkModelAnswer(
    data: Omit<ModelAnswer, 'provisions'> & { provisions?: string[] },
    hits: SearchHit[],
    citations: ResolvedCitation[],
  ): AnswerResult {
    const valid = new Map(hits.map((h, i) => [sourceId(i), h]));
    const inline = [...data.answer.matchAll(/\[(S\d+)\]/g)].map((m) => m[1]);
    const claimed = [...new Set([...data.sources, ...inline])];
    const invalid = claimed.filter((id) => !valid.has(id));
    const used = claimed.filter((id) => valid.has(id));
    const base = {
      citations,
      model: this.model,
      ...(invalid.length > 0 ? { invalidSourceIds: invalid } : {}),
    };

    // Saying a cited provision is revoked is an answer, even if the model
    // labelled it a refusal (it sometimes reads "no text in force" as "cannot answer").
    const reportsStatus = used.some((id) => valid.get(id)!.chunkId < 0);
    if (data.status === 'refused' && !reportsStatus) {
      return {
        ...base,
        status: 'refused',
        text: data.answer || NO_EVIDENCE,
        sources: [],
        refusalReason: data.refusalReason ?? 'model_refused',
      };
    }
    if (used.length === 0) {
      return {
        ...base,
        status: 'refused',
        text: NO_EVIDENCE,
        sources: [],
        refusalReason: 'answer_without_valid_source',
      };
    }
    const declared = this.checkProvisions(
      data.provisions ?? [],
      used.map((id) => valid.get(id)!),
    );
    return {
      ...base,
      status: 'answered',
      text: data.answer,
      provisions: declared.provisions,
      ...(declared.invalid.length > 0
        ? { invalidProvisions: declared.invalid }
        : {}),
      sources: used.map((id) => toAnswerSource(id, valid.get(id)!)),
    };
  }
}
