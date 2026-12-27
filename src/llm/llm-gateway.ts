import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Logger } from '@nestjs/common';
import {
  generateText,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
  stepCountIs,
  streamText,
  type ToolSet,
  type FlexibleSchema,
  type LanguageModel,
  type LanguageModelCallOptions,
  type LanguageModelUsage,
  type ModelMessage,
  type JSONValue,
} from 'ai';
import {
  RunBudgetExceededError,
  StructuredOutputError,
  UnknownModelError,
  describeInvalidOutput,
  errorMessage,
} from './errors.js';
import { noTracer, type CallTracer } from '../observability/call-tracer.js';
import { promptLabel, type PromptVersion } from './prompt-version.js';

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
  /** Of the input tokens, those the provider read from its prompt cache. */
  cachedInputTokens?: number;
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
  /**
   * Tool calling only: the tools the model called, by name, in order. Their
   * arguments are not recorded, for the same reason as the prompt.
   */
  toolCalls?: string[];
  /** Tool calling only: model steps the call took. */
  steps?: number;
  /** The run the call belongs to (`withRun`), such as a contract review. */
  runId?: string;
  /** The prompt and its version (`answer@1a2b3c4d`), when the caller named it. */
  prompt?: string;
};

/** Limits of a run (`withRun`). Calls that failed count too: they cost tokens. */
export type RunLimits = {
  runId: string;
  /** US$. No new call starts once the run has spent this much. */
  maxCost?: number;
  /** No new call starts once the run has made this many. */
  maxCalls?: number;
};

/** What a run spent: every recorded call, failed attempts included. */
export type RunSpend = { cost: number; calls: number };

type RunScope = RunLimits & RunSpend;

export type GenerateResult = { text: string; record: CallRecord };

export type StructuredResult<T> = {
  data: T;
  /** How many calls it took to get a valid object. */
  attempts: number;
  /** Record of the call that produced the valid object. */
  record: CallRecord;
};

/** Options every call takes. */
export type CallOptions = {
  /** The prompt the call used, for the log and the trace (see `promptVersion`). */
  prompt?: PromptVersion;
};

export type StructuredOptions = CallOptions & {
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
  /** Time limit of each attempt of this call, in ms. Default: the gateway's. */
  timeoutMs?: number;
};

/** What `streamStructured` yields. */
export type StructuredStreamEvent<T> =
  /** The object so far; fields fill in as the model writes them. */
  | { type: 'partial'; partial: Record<string, unknown> }
  /** The attempt failed after partials were sent: forget them, a new attempt follows. */
  | { type: 'reset' }
  | { type: 'done'; result: StructuredResult<T> };

/** A tool the model may call: what it is for, its input, and how to run it. */
export type ToolDefinition = {
  /** Read by the model to choose the tool: say when to use it and when not. */
  description: string;
  inputSchema: FlexibleSchema<unknown>;
  /** Without it, the call is returned to the caller and not run. */
  execute?: (input: unknown) => Promise<unknown>;
};

export type ToolCallResult = {
  name: string;
  input: unknown;
  /** What the tool returned, when it was run. */
  output?: unknown;
};

export type ToolsOptions = Omit<StructuredOptions, 'maxAttempts'> & {
  /** Instructions sent as the system message. */
  system?: string;
  /**
   * Model steps at most: 1 returns the first tool calls (run, when they have
   * `execute`, but not read by the model); more lets the model read the
   * results and go on. Default: 1.
   */
  maxSteps?: number;
};

export type ToolsResult = {
  /** The model's last text, empty when it ended on a tool call. */
  text: string;
  /** Every tool call of every step, in order. */
  toolCalls: ToolCallResult[];
  /** Record of the whole call, usage summed over the steps. */
  record: CallRecord;
};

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
  /** Where each call goes besides the log, such as Langfuse. Default: nowhere. */
  tracer?: CallTracer;
};

/** What the trace may receive of a call, besides its record. */
type CallTrace = { prompt?: PromptVersion; input?: unknown; output?: unknown };

const promptField = (prompt?: PromptVersion) =>
  prompt ? { prompt: promptLabel(prompt) } : {};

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
  private readonly tracer: CallTracer;
  private readonly runs = new AsyncLocalStorage<RunScope>();

  constructor(
    private readonly models: Record<string, LanguageModel>,
    options: GatewayOptions = {},
  ) {
    this.prices = options.prices ?? {};
    this.recordCall = options.recordCall ?? logToFile();
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.tracer = options.tracer ?? noTracer;
  }

  /**
   * Groups the calls `fn` makes, and the spans it opens, under one named
   * observation in the trace (an answer: its retrieval and its model call).
   */
  span<T>(name: string, fn: () => Promise<T>): Promise<T> {
    return this.tracer.span(name, fn);
  }

  /** Sends what the tracer still holds; called when the app shuts down. */
  async flush(): Promise<void> {
    await this.tracer.flush();
  }

  listModels(): string[] {
    return Object.keys(this.models);
  }

  /**
   * Runs `fn` as part of a run: every call it makes is recorded with the
   * run's id and counted, and a call that would start past `maxCost` or
   * `maxCalls` throws `RunBudgetExceededError` instead. Returns what `fn`
   * returned and what its calls spent.
   */
  async withRun<T>(
    limits: RunLimits,
    fn: () => Promise<T>,
  ): Promise<{ value: T; spent: RunSpend }> {
    const scope: RunScope = { ...limits, cost: 0, calls: 0 };
    try {
      const value = await this.runs.run(scope, fn);
      return { value, spent: { cost: scope.cost, calls: scope.calls } };
    } catch (error) {
      if (error instanceof Error) {
        Object.assign(error, {
          spent: { cost: scope.cost, calls: scope.calls },
        });
      }
      throw error;
    }
  }

  /** Throws when the current run has no budget left for another call. */
  private checkRun(): void {
    const run = this.runs.getStore();
    if (!run) return;
    const spent = { cost: run.cost, calls: run.calls };
    if (run.maxCost !== undefined && run.cost >= run.maxCost) {
      throw new RunBudgetExceededError(run.runId, 'cost', spent);
    }
    if (run.maxCalls !== undefined && run.calls >= run.maxCalls) {
      throw new RunBudgetExceededError(run.runId, 'calls', spent);
    }
  }

  async generate(
    modelId: string,
    prompt: string,
    options: CallOptions = {},
  ): Promise<GenerateResult> {
    const model = this.models[modelId];
    if (!model) throw new UnknownModelError(modelId, this.listModels());
    this.checkRun();

    const startedAt = Date.now();
    const base = {
      timestamp: new Date(startedAt).toISOString(),
      model: modelId,
      promptChars: prompt.length,
      ...promptField(options.prompt),
    };
    const trace = { prompt: options.prompt, input: prompt };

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
      await this.writeRecord(record, { ...trace, output: text });
      return { text, record };
    } catch (error) {
      await this.writeRecord(
        {
          ...base,
          status: 'error',
          ms: Date.now() - startedAt,
          error: errorMessage(error),
        },
        trace,
      );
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
      this.checkRun();
      const startedAt = Date.now();
      const base = {
        timestamp: new Date(startedAt).toISOString(),
        model: modelId,
        promptChars: prompt.length,
        attempt,
        ...(options.reasoning ? { reasoning: options.reasoning } : {}),
        ...promptField(options.prompt),
      };
      // A copy: the retries below add to `messages`.
      const trace = { prompt: options.prompt, input: [...messages] };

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
          await this.writeRecord(
            {
              ...base,
              status: 'error',
              ms: Date.now() - startedAt,
              ...this.usageFields(modelId, usage),
              error: `finish reason: ${finishReason}`,
            },
            trace,
          );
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
        await this.writeRecord(record, { ...trace, output });
        return { data: output, attempts: attempt, record };
      } catch (error) {
        if (error instanceof StructuredOutputError) throw error;
        const noObject = NoObjectGeneratedError.isInstance(error)
          ? error
          : undefined;
        await this.writeRecord(
          {
            ...base,
            status: 'error',
            ms: Date.now() - startedAt,
            ...this.usageFields(modelId, noObject?.usage),
            error: errorMessage(error),
          },
          { ...trace, output: noObject?.text },
        );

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
      this.checkRun();
      const startedAt = Date.now();
      const base = {
        timestamp: new Date(startedAt).toISOString(),
        model: modelId,
        promptChars: prompt.length,
        attempt,
        ...(options.reasoning ? { reasoning: options.reasoning } : {}),
        ...promptField(options.prompt),
      };
      // A copy: the retries below add to `messages`.
      const trace = { prompt: options.prompt, input: [...messages] };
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
          await this.writeRecord(
            {
              ...base,
              status: 'error',
              ms: Date.now() - startedAt,
              ...this.usageFields(modelId, usage),
              error: `finish reason: ${finishReason}`,
            },
            trace,
          );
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
        await this.writeRecord(record, { ...trace, output });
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
        await this.writeRecord(
          {
            ...base,
            status: 'error',
            ms: Date.now() - startedAt,
            ...this.usageFields(modelId, noObject?.usage),
            error: errorMessage(error),
          },
          { ...trace, output: noObject?.text },
        );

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

  /**
   * Lets the model call tools (function calling). With `maxSteps` 1 (the
   * default) it returns the calls the model chose, which is what a tool
   * selection eval needs (give tools without `execute` to skip running them);
   * with more, the model reads the results of the tools it ran and goes on. Invalid inputs come back as
   * calls with the error as output, so the caller sees them.
   */
  async generateWithTools(
    modelId: string,
    prompt: string | ModelMessage[],
    tools: Record<string, ToolDefinition>,
    options: ToolsOptions = {},
  ): Promise<ToolsResult> {
    const model = this.models[modelId];
    if (!model) throw new UnknownModelError(modelId, this.listModels());

    this.checkRun();
    const messages: ModelMessage[] =
      typeof prompt === 'string' ? [{ role: 'user', content: prompt }] : prompt;
    const startedAt = Date.now();
    const base = {
      timestamp: new Date(startedAt).toISOString(),
      model: modelId,
      promptChars:
        (options.system?.length ?? 0) +
        messages.reduce(
          (total, m) =>
            total +
            (typeof m.content === 'string'
              ? m.content.length
              : JSON.stringify(m.content).length),
          0,
        ),
      ...(options.reasoning ? { reasoning: options.reasoning } : {}),
      ...promptField(options.prompt),
    };
    const trace = {
      prompt: options.prompt,
      input: { system: options.system, messages },
    };
    const toolSet: ToolSet = Object.fromEntries(
      Object.entries(tools).map(([name, t]) => [
        name,
        // `tool()` only types its argument; the set is typed at runtime here.
        {
          description: t.description,
          inputSchema: t.inputSchema,
          ...(t.execute ? { execute: t.execute } : {}),
        } as ToolSet[string],
      ]),
    );

    try {
      const result = await generateText({
        model,
        system: options.system,
        messages,
        tools: toolSet,
        stopWhen: stepCountIs(options.maxSteps ?? 1),
        reasoning: options.reasoning,
        ...(options.routing
          ? { providerOptions: { openrouter: { provider: options.routing } } }
          : {}),
        include: { responseBody: true },
        abortSignal: this.abortSignal(options),
      });
      const toolCalls: ToolCallResult[] = result.steps.flatMap((step) =>
        step.toolCalls.map((call) => {
          const done = step.toolResults.find(
            (r) => r.toolCallId === call.toolCallId,
          );
          const failed =
            call.invalid === true
              ? { output: { error: errorMessage(call.error) } }
              : {};
          return {
            name: call.toolName,
            input: call.input,
            ...(done ? { output: done.output } : failed),
          };
        }),
      );
      const record: CallRecord = {
        ...base,
        status: 'ok',
        ms: Date.now() - startedAt,
        ...this.usageFields(modelId, result.totalUsage),
        ...providerField(result.response.body),
        toolCalls: toolCalls.map((c) => c.name),
        steps: result.steps.length,
      };
      await this.writeRecord(record, {
        ...trace,
        output: { text: result.text, toolCalls },
      });
      return { text: result.text, toolCalls, record };
    } catch (error) {
      await this.writeRecord(
        {
          ...base,
          status: 'error',
          ms: Date.now() - startedAt,
          error: errorMessage(error),
        },
        trace,
      );
      throw error;
    }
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
    const timeout = AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs);
    return options.signal
      ? AbortSignal.any([timeout, options.signal])
      : timeout;
  }

  /** A logging or tracing failure must never turn a good answer into an error. */
  private async writeRecord(
    record: CallRecord,
    trace: CallTrace = {},
  ): Promise<void> {
    const run = this.runs.getStore();
    if (run) {
      record = { ...record, runId: run.runId };
      run.cost += record.cost ?? 0;
      run.calls += 1;
    }
    try {
      await this.recordCall(record);
    } catch (error) {
      this.logger.error(`Could not record LLM call: ${errorMessage(error)}`);
    }
    try {
      this.tracer.generation({ record, ...trace });
    } catch (error) {
      this.logger.error(`Could not trace LLM call: ${errorMessage(error)}`);
    }
  }

  private usageFields(modelId: string, usage: LanguageModelUsage | undefined) {
    if (!usage) return {};
    return {
      inputTokens: usage.inputTokens,
      ...(usage.inputTokenDetails?.cacheReadTokens
        ? { cachedInputTokens: usage.inputTokenDetails.cacheReadTokens }
        : {}),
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
