import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Logger } from '@nestjs/common';
import {
  generateText,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
  streamText,
  type FlexibleSchema,
  type LanguageModel,
  type LanguageModelCallOptions,
  type LanguageModelUsage,
  type ModelMessage,
  type JSONValue,
} from 'ai';
import {
  StructuredOutputError,
  UnknownModelError,
  describeInvalidOutput,
  errorMessage,
} from './errors.js';

/** Price in US dollars per 1 million tokens. */
export type Price = { input: number; output: number };

export type CallRecord = {
  timestamp: string;
  model: string;
  status: 'ok' | 'error';
  ms: number;
  /** Prompt length only. The text is never recorded because it may hold sensitive data. */
  promptChars: number;
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cost?: number;
  error?: string;
  /** Attempt number, set only on structured output calls (1 = first try). */
  attempt?: number;
  /** Reasoning level requested for the call, when one was set (structured output calls). */
  reasoning?: string;
  /** Upstream provider that served the call, when the API reports it (OpenRouter does). */
  provider?: string;
};

export type GenerateResult = { text: string; record: CallRecord };

export type StructuredResult<T> = {
  data: T;
  /** How many calls it took to get a valid object. */
  attempts: number;
  /** Record of the call that produced the valid object. */
  record: CallRecord;
};

export type StructuredOptions = {
  /** Total tries, the first one included. Default: 3. */
  maxAttempts?: number;
  /** How much the model reasons before answering (sent as reasoning_effort). Default: the provider's. */
  reasoning?: LanguageModelCallOptions['reasoning'];
  /**
   * OpenRouter provider routing for this call only (for example `{ only: ['deepinfra/fp8'] }`).
   * It is merged over the model's default routing and ignored by other providers.
   */
  routing?: Record<string, JSONValue>;
  /** Cancels the call, for instance when the client that asked for it went away. */
  signal?: AbortSignal;
};

/** What `streamStructured` yields. */
export type StructuredStreamEvent<T> =
  /** The object so far; fields fill in as the model writes them. */
  | { type: 'partial'; partial: Record<string, unknown> }
  /** The attempt failed after partials were sent: forget them, a new attempt follows. */
  | { type: 'reset' }
  | { type: 'done'; result: StructuredResult<T> };

export type CompareEntry =
  | ({ model: string; ok: true } & GenerateResult)
  | { model: string; ok: false; error: string };

export type GatewayOptions = {
  /** Price table per model, used when the provider does not report the cost. */
  prices?: Record<string, Price>;
  /** Where each call record goes. Default: a JSONL file. */
  recordCall?: (record: CallRecord) => Promise<void>;
  /** Abort a call that takes longer than this. Default: 60 seconds. */
  timeoutMs?: number;
};

export const DEFAULT_LOG_FILE = 'logs/llm-calls.jsonl';
export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_ATTEMPTS = 3;

/**
 * OpenRouter puts the name of the upstream provider in the response body, which the
 * AI SDK only keeps when asked (`include.responseBody`).
 */
function providerField(body: unknown): { provider?: string } {
  const provider = (body as { provider?: unknown } | null | undefined)
    ?.provider;
  return typeof provider === 'string' ? { provider } : {};
}

export function logToFile(path: string = DEFAULT_LOG_FILE) {
  return async (record: CallRecord) => {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, JSON.stringify(record) + '\n');
  };
}

/**
 * Single layer between the app and the LLM providers: picks the model by name,
 * calls the AI SDK, returns the result in one format and records every call.
 */
export class LlmGateway {
  private readonly logger = new Logger(LlmGateway.name);
  private readonly prices: Record<string, Price>;
  private readonly recordCall: (record: CallRecord) => Promise<void>;
  private readonly timeoutMs: number;

  constructor(
    private readonly models: Record<string, LanguageModel>,
    options: GatewayOptions = {},
  ) {
    this.prices = options.prices ?? {};
    this.recordCall = options.recordCall ?? logToFile();
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  listModels(): string[] {
    return Object.keys(this.models);
  }

  async generate(modelId: string, prompt: string): Promise<GenerateResult> {
    const model = this.models[modelId];
    if (!model) throw new UnknownModelError(modelId, this.listModels());

    const startedAt = Date.now();
    const base = {
      timestamp: new Date(startedAt).toISOString(),
      model: modelId,
      promptChars: prompt.length,
    };

    try {
      const { text, usage, response } = await generateText({
        model,
        prompt,
        include: { responseBody: true },
        abortSignal: AbortSignal.timeout(this.timeoutMs),
      });

      const record: CallRecord = {
        ...base,
        status: 'ok',
        ms: Date.now() - startedAt,
        ...this.usageFields(modelId, usage),
        ...providerField(response.body),
      };

      // writeRecord never throws, so the catch below only sees model errors.
      await this.writeRecord(record);
      return { text, record };
    } catch (error) {
      await this.writeRecord({
        ...base,
        status: 'error',
        ms: Date.now() - startedAt,
        error: errorMessage(error),
      });
      throw error;
    }
  }

  /**
   * Asks for an object that matches `schema`. When the answer does not validate,
   * it tries again, sending the previous answer and the error back to the model.
   * Every attempt is recorded, including the ones that failed (they cost tokens).
   */
  async generateStructured<T>(
    modelId: string,
    prompt: string,
    schema: FlexibleSchema<T>,
    options: StructuredOptions = {},
  ): Promise<StructuredResult<T>> {
    const model = this.models[modelId];
    if (!model) throw new UnknownModelError(modelId, this.listModels());

    const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const messages: ModelMessage[] = [{ role: 'user', content: prompt }];
    let lastProblem = '';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const startedAt = Date.now();
      const base = {
        timestamp: new Date(startedAt).toISOString(),
        model: modelId,
        promptChars: prompt.length,
        attempt,
        ...(options.reasoning ? { reasoning: options.reasoning } : {}),
      };

      try {
        const result = await generateText({
          model,
          messages,
          reasoning: options.reasoning,
          ...(options.routing
            ? { providerOptions: { openrouter: { provider: options.routing } } }
            : {}),
          output: Output.object({ schema }),
          include: { responseBody: true },
          abortSignal: this.abortSignal(options),
        });
        const { usage, finishReason } = result;

        // `result.output` throws when the model did not finish normally, so the
        // finish reason is checked first to tell truncated and blocked answers apart.
        if (finishReason === 'length' || finishReason === 'content-filter') {
          const reason = finishReason === 'length' ? 'truncated' : 'refused';
          await this.writeRecord({
            ...base,
            status: 'error',
            ms: Date.now() - startedAt,
            ...this.usageFields(modelId, usage),
            error: `finish reason: ${finishReason}`,
          });
          throw new StructuredOutputError(
            reason,
            attempt,
            `the model finished with "${finishReason}"`,
          );
        }
        const output = result.output;

        const record: CallRecord = {
          ...base,
          status: 'ok',
          ms: Date.now() - startedAt,
          ...this.usageFields(modelId, usage),
          ...providerField(result.response.body),
        };
        await this.writeRecord(record);
        return { data: output, attempts: attempt, record };
      } catch (error) {
        if (error instanceof StructuredOutputError) throw error;
        const noObject = NoObjectGeneratedError.isInstance(error)
          ? error
          : undefined;
        await this.writeRecord({
          ...base,
          status: 'error',
          ms: Date.now() - startedAt,
          ...this.usageFields(modelId, noObject?.usage),
          error: errorMessage(error),
        });

        // Network errors and timeouts are not the model's fault: do not retry here.
        if (!noObject && !NoOutputGeneratedError.isInstance(error)) throw error;

        lastProblem = describeInvalidOutput(error);
        if (noObject?.finishReason === 'length') {
          throw new StructuredOutputError('truncated', attempt, lastProblem);
        }
        if (noObject?.finishReason === 'content-filter') {
          throw new StructuredOutputError('refused', attempt, lastProblem);
        }

        if (noObject?.text) {
          messages.push({ role: 'assistant', content: noObject.text });
        }
        messages.push({
          role: 'user',
          content: `That answer was not valid: ${lastProblem} Answer again with only the corrected JSON.`,
        });
      }
    }

    throw new StructuredOutputError('invalid', maxAttempts, lastProblem);
  }

  /**
   * Like `generateStructured`, but yields the object while the model writes it.
   * An attempt that fails after partials went out yields `reset` first, so the
   * caller can drop what it showed. The last event is `done` with the valid
   * object, or the method throws the same errors as `generateStructured`.
   * The records do not name the upstream provider: a stream keeps no response body.
   */
  async *streamStructured<T>(
    modelId: string,
    prompt: string,
    schema: FlexibleSchema<T>,
    options: StructuredOptions = {},
  ): AsyncGenerator<StructuredStreamEvent<T>> {
    const model = this.models[modelId];
    if (!model) throw new UnknownModelError(modelId, this.listModels());

    const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const messages: ModelMessage[] = [{ role: 'user', content: prompt }];
    let lastProblem = '';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const startedAt = Date.now();
      const base = {
        timestamp: new Date(startedAt).toISOString(),
        model: modelId,
        promptChars: prompt.length,
        attempt,
        ...(options.reasoning ? { reasoning: options.reasoning } : {}),
      };
      let sentPartials = false;

      try {
        const result = streamText({
          model,
          messages,
          reasoning: options.reasoning,
          ...(options.routing
            ? { providerOptions: { openrouter: { provider: options.routing } } }
            : {}),
          output: Output.object({ schema }),
          abortSignal: this.abortSignal(options),
          // Failures reach the promises awaited below; without this the SDK logs them too.
          onError: () => {},
        });

        for await (const partial of result.partialOutputStream) {
          sentPartials = true;
          yield {
            type: 'partial',
            partial: partial as Record<string, unknown>,
          };
        }
        const finishReason = await result.finishReason;
        const usage = await result.usage;

        if (finishReason === 'length' || finishReason === 'content-filter') {
          const reason = finishReason === 'length' ? 'truncated' : 'refused';
          await this.writeRecord({
            ...base,
            status: 'error',
            ms: Date.now() - startedAt,
            ...this.usageFields(modelId, usage),
            error: `finish reason: ${finishReason}`,
          });
          throw new StructuredOutputError(
            reason,
            attempt,
            `the model finished with "${finishReason}"`,
          );
        }
        const output = await result.output;

        const record: CallRecord = {
          ...base,
          status: 'ok',
          ms: Date.now() - startedAt,
          ...this.usageFields(modelId, usage),
        };
        await this.writeRecord(record);
        yield {
          type: 'done',
          result: { data: output, attempts: attempt, record },
        };
        return;
      } catch (error) {
        if (error instanceof StructuredOutputError) throw error;
        const noObject = NoObjectGeneratedError.isInstance(error)
          ? error
          : undefined;
        await this.writeRecord({
          ...base,
          status: 'error',
          ms: Date.now() - startedAt,
          ...this.usageFields(modelId, noObject?.usage),
          error: errorMessage(error),
        });

        if (!noObject && !NoOutputGeneratedError.isInstance(error)) throw error;

        lastProblem = describeInvalidOutput(error);
        if (noObject?.finishReason === 'length') {
          throw new StructuredOutputError('truncated', attempt, lastProblem);
        }
        if (noObject?.finishReason === 'content-filter') {
          throw new StructuredOutputError('refused', attempt, lastProblem);
        }

        if (noObject?.text) {
          messages.push({ role: 'assistant', content: noObject.text });
        }
        messages.push({
          role: 'user',
          content: `That answer was not valid: ${lastProblem} Answer again with only the corrected JSON.`,
        });
        if (sentPartials && attempt < maxAttempts) yield { type: 'reset' };
      }
    }

    throw new StructuredOutputError('invalid', maxAttempts, lastProblem);
  }

  /** Calls several models with the same prompt. One failure does not stop the others. */
  async compare(
    prompt: string,
    modelIds: string[] = this.listModels(),
  ): Promise<CompareEntry[]> {
    const settled = await Promise.allSettled(
      modelIds.map((id) => this.generate(id, prompt)),
    );

    return settled.map((outcome, i) =>
      outcome.status === 'fulfilled'
        ? { model: modelIds[i], ok: true as const, ...outcome.value }
        : {
            model: modelIds[i],
            ok: false as const,
            error: errorMessage(outcome.reason),
          },
    );
  }

  /** The call's time limit, plus the caller's own signal when there is one. */
  private abortSignal(options: StructuredOptions): AbortSignal {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    return options.signal
      ? AbortSignal.any([timeout, options.signal])
      : timeout;
  }

  /** A logging failure must never turn a good answer into an error. */
  private async writeRecord(record: CallRecord): Promise<void> {
    try {
      await this.recordCall(record);
    } catch (error) {
      this.logger.error(`Could not record LLM call: ${errorMessage(error)}`);
    }
  }

  private usageFields(modelId: string, usage: LanguageModelUsage | undefined) {
    if (!usage) return {};
    return {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      reasoningTokens: usage.outputTokenDetails?.reasoningTokens ?? 0,
      cost: this.cost(
        modelId,
        usage.inputTokens,
        usage.outputTokens,
        usage.raw,
      ),
    };
  }

  /** Cost reported by the provider (OpenRouter sends `cost`); else the price table; else zero. */
  private cost(
    modelId: string,
    inputTokens: number | undefined,
    outputTokens: number | undefined,
    raw: unknown,
  ): number {
    const reported = (raw as { cost?: unknown } | undefined)?.cost;
    if (typeof reported === 'number') return reported;
    const price = this.prices[modelId];
    if (!price) return 0;
    return (
      ((inputTokens ?? 0) * price.input + (outputTokens ?? 0) * price.output) /
      1_000_000
    );
  }
}
