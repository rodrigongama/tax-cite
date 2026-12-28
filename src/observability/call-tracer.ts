import { context } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BasicTracerProvider,
  type SpanExporter,
} from '@opentelemetry/sdk-trace-base';
import { LangfuseSpanProcessor } from '@langfuse/otel';
import {
  propagateAttributes,
  setLangfuseTracerProvider,
  startActiveObservation,
  startObservation,
  type LangfuseGenerationAttributes,
} from '@langfuse/tracing';
import type { CallRecord } from '../llm/llm-gateway.js';
import type { PromptVersion } from '../llm/prompt-version.js';
import { maskDeep, maskPersonalData } from './personal-data.js';
import { currentTraceContent } from './trace-content.js';

/** One model call, as the gateway saw it. */
export type GenerationEvent = {
  record: CallRecord;
  prompt?: PromptVersion;
  /** What was sent and what came back. Dropped unless the content is public. */
  input?: unknown;
  output?: unknown;
};

/**
 * Where the gateway sends its calls besides the local log. The default sends
 * nothing; with Langfuse keys set, `createCallTracer` returns one that does.
 */
export interface CallTracer {
  generation(event: GenerationEvent): void;
  /** Groups what `fn` does (calls, nested spans) under one observation. */
  span<T>(name: string, fn: () => Promise<T>): Promise<T>;
  flush(): Promise<void>;
}

export const noTracer: CallTracer = {
  generation: () => {},
  span: (_name, fn) => fn(),
  flush: async () => {},
};

/** An error message can quote the model's text: keep it short, and masked. */
const shortError = (error: string) => maskPersonalData(error).slice(0, 300);

/** The Langfuse attributes of a call, with text only when the content is public. */
export function generationAttributes(
  event: GenerationEvent,
  content = currentTraceContent(),
): LangfuseGenerationAttributes {
  const { record, prompt } = event;
  const text =
    content === 'public'
      ? { input: maskDeep(event.input), output: maskDeep(event.output) }
      : {};
  return {
    ...text,
    model: record.model,
    usageDetails: {
      input: record.inputTokens ?? 0,
      output: record.outputTokens ?? 0,
      reasoning: record.reasoningTokens ?? 0,
      ...(record.cachedInputTokens
        ? { input_cached: record.cachedInputTokens }
        : {}),
    },
    ...(record.cost !== undefined
      ? { costDetails: { total: record.cost } }
      : {}),
    ...(prompt ? { version: prompt.version } : {}),
    level: record.status === 'error' ? 'ERROR' : 'DEFAULT',
    ...(record.error ? { statusMessage: shortError(record.error) } : {}),
    metadata: {
      content,
      promptChars: record.promptChars,
      ...(prompt ? { prompt: prompt.name } : {}),
      ...(record.provider ? { provider: record.provider } : {}),
      ...(record.attempt ? { attempt: record.attempt } : {}),
      ...(record.reasoning ? { reasoning: record.reasoning } : {}),
      ...(record.toolCalls ? { toolCalls: record.toolCalls } : {}),
      ...(record.steps ? { steps: record.steps } : {}),
      ...(record.runId ? { runId: record.runId } : {}),
    },
  };
}

/** Sends each call to Langfuse as a generation. */
export class LangfuseCallTracer implements CallTracer {
  constructor(private readonly provider: BasicTracerProvider) {}

  generation(event: GenerationEvent): void {
    const { record } = event;
    const startedAt = new Date(record.timestamp);
    const content = currentTraceContent();
    propagateAttributes(
      {
        ...(record.runId ? { sessionId: record.runId } : {}),
        tags: [content, ...(event.prompt ? [event.prompt.name] : [])],
      },
      () => {
        startObservation(
          event.prompt?.name ?? 'llm-call',
          generationAttributes(event, content),
          { asType: 'generation', startTime: startedAt },
        ).end(new Date(startedAt.getTime() + record.ms));
      },
    );
  }

  span<T>(name: string, fn: () => Promise<T>): Promise<T> {
    return startActiveObservation(name, () => fn());
  }

  async flush(): Promise<void> {
    await this.provider.forceFlush();
  }
}

/**
 * The tracer for this process: Langfuse when LANGFUSE_PUBLIC_KEY and
 * LANGFUSE_SECRET_KEY are set (LANGFUSE_BASE_URL picks the region; EU by
 * default), otherwise none. `exporter` replaces the network export (tests).
 */
export function createCallTracer(
  env: NodeJS.ProcessEnv = process.env,
  exporter?: SpanExporter,
): CallTracer {
  if (!exporter && !(env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY)) {
    return noTracer;
  }
  const processor = new LangfuseSpanProcessor({
    ...(exporter ? { exporter } : {}),
    publicKey: env.LANGFUSE_PUBLIC_KEY,
    secretKey: env.LANGFUSE_SECRET_KEY,
    ...(env.LANGFUSE_BASE_URL ? { baseUrl: env.LANGFUSE_BASE_URL } : {}),
    environment:
      env.LANGFUSE_TRACING_ENVIRONMENT ?? env.NODE_ENV ?? 'development',
    // Documents in a prompt are text; nothing here is media to upload.
    mediaUploadEnabled: false,
  });
  const provider = new BasicTracerProvider({ spanProcessors: [processor] });
  // Nested spans need the async context; returns false if one is already set.
  context.setGlobalContextManager(
    new AsyncLocalStorageContextManager().enable(),
  );
  // Only Langfuse's own spans use this provider; the global one stays untouched.
  setLangfuseTracerProvider(provider);
  return new LangfuseCallTracer(provider);
}
