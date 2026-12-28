import { APICallError } from 'ai';
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import { z } from 'zod';
import {
  RunBudgetExceededError,
  StructuredOutputError,
  UnknownModelError,
} from './errors.js';
import { LlmGateway, type CallRecord } from './llm-gateway.js';

function fakeModel(
  options: { text?: string; raw?: Record<string, unknown> } = {},
) {
  return new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: 'text', text: options.text ?? 'answer' }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 30, text: 20, reasoning: 10 },
        raw: options.raw as never,
      },
      warnings: [],
    },
  });
}

function failingModel(message: string) {
  return new MockLanguageModelV4({
    doGenerate: async () => {
      throw new Error(message);
    },
  });
}

describe('LlmGateway', () => {
  let records: CallRecord[];
  const recordCall = async (record: CallRecord) => {
    records.push(record);
  };

  beforeEach(() => {
    records = [];
  });

  it('returns the text and records tokens, time and prompt length', async () => {
    const gateway = new LlmGateway({ fake: fakeModel() }, { recordCall });

    const { text, record } = await gateway.generate('fake', 'hello');

    expect(text).toBe('answer');
    expect(record).toMatchObject({
      model: 'fake',
      status: 'ok',
      promptChars: 5,
      inputTokens: 10,
      outputTokens: 30,
      reasoningTokens: 10,
      cost: 0,
    });
    expect(record.ms).toBeGreaterThanOrEqual(0);
    expect(records).toHaveLength(1);
  });

  it('does not record the prompt text', async () => {
    const gateway = new LlmGateway({ fake: fakeModel() }, { recordCall });
    await gateway.generate('fake', 'client secret');
    expect(JSON.stringify(records)).not.toContain('client secret');
  });

  it('uses the cost reported by the provider', async () => {
    const gateway = new LlmGateway(
      { fake: fakeModel({ raw: { cost: 0.0042 } }) },
      { recordCall },
    );
    const { record } = await gateway.generate('fake', 'hi');
    expect(record.cost).toBe(0.0042);
  });

  it('falls back to the price table when the provider reports no cost', async () => {
    const gateway = new LlmGateway(
      { fake: fakeModel() },
      { recordCall, prices: { fake: { input: 1, output: 2 } } },
    );
    const { record } = await gateway.generate('fake', 'hi');
    // (10 * 1 + 30 * 2) / 1,000,000
    expect(record.cost).toBeCloseTo(0.00007, 10);
  });

  it('records the error and rethrows when the model fails', async () => {
    const gateway = new LlmGateway(
      { broken: failingModel('rate limit') },
      { recordCall },
    );

    await expect(gateway.generate('broken', 'hi')).rejects.toThrow(
      'rate limit',
    );
    expect(records[0]).toMatchObject({ status: 'error', model: 'broken' });
    expect(records[0].error).toContain('rate limit');
  });

  it('still returns the answer when recording fails', async () => {
    const gateway = new LlmGateway(
      { fake: fakeModel() },
      {
        recordCall: async () => {
          throw new Error('disk full');
        },
      },
    );

    const { text } = await gateway.generate('fake', 'hi');
    expect(text).toBe('answer');
  });

  it('aborts a call that exceeds the timeout', async () => {
    const hanging = new MockLanguageModelV4({
      doGenerate: (options) =>
        new Promise((_resolve, reject) => {
          options.abortSignal?.addEventListener('abort', () =>
            reject(options.abortSignal?.reason),
          );
        }),
    });
    const gateway = new LlmGateway({ hanging }, { recordCall, timeoutMs: 30 });

    await expect(gateway.generate('hanging', 'hi')).rejects.toThrow();
    expect(records[0]).toMatchObject({ status: 'error', model: 'hanging' });
  });

  it('records the input tokens read from the provider cache', async () => {
    const cached = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: 'text', text: 'answer' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: {
            total: 100,
            noCache: 40,
            cacheRead: 60,
            cacheWrite: 0,
          },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
        warnings: [],
      },
    });
    const gateway = new LlmGateway(
      { cached, fake: fakeModel() },
      { recordCall },
    );

    await gateway.generate('cached', 'hi');
    await gateway.generate('fake', 'hi');

    expect(records[0]).toMatchObject({
      inputTokens: 100,
      cachedInputTokens: 60,
    });
    expect(records[1]).not.toHaveProperty('cachedInputTokens');
  });

  it('gives one call a time limit of its own', async () => {
    const slow = (ms: number) =>
      new MockLanguageModelV4({
        doGenerate: async (options) => {
          // Answers after `ms`, unless the call is aborted first.
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, ms);
            options.abortSignal?.addEventListener('abort', () => {
              clearTimeout(timer);
              reject(options.abortSignal?.reason);
            });
          });
          return {
            content: [{ type: 'text', text: '{"name":"Ana","age":null}' }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: {
                total: 1,
                noCache: 1,
                cacheRead: 0,
                cacheWrite: 0,
              },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
            warnings: [],
          };
        },
      });
    const schema = z.object({ name: z.string(), age: z.number().nullable() });
    const gateway = new LlmGateway(
      { slow: slow(80) },
      { recordCall, timeoutMs: 20 },
    );

    await expect(
      gateway.generateStructured('slow', 'who?', schema, { maxAttempts: 1 }),
    ).rejects.toThrow();
    const result = await gateway.generateStructured('slow', 'who?', schema, {
      maxAttempts: 1,
      timeoutMs: 1000,
    });
    expect(result.data).toEqual({ name: 'Ana', age: null });
  });

  it('rejects an unknown model and lists the available ones', async () => {
    const gateway = new LlmGateway({ fake: fakeModel() }, { recordCall });
    await expect(gateway.generate('missing', 'hi')).rejects.toThrow(
      UnknownModelError,
    );
    await expect(gateway.generate('missing', 'hi')).rejects.toThrow('fake');
  });

  it('compares models and one failure does not stop the others', async () => {
    const gateway = new LlmGateway(
      { good: fakeModel(), broken: failingModel('offline') },
      { recordCall },
    );

    const results = await gateway.compare('hi');

    expect(results).toHaveLength(2);
    expect(results.find((r) => r.model === 'good')?.ok).toBe(true);
    expect(results.find((r) => r.model === 'broken')?.ok).toBe(false);
  });
});

describe('LlmGateway.withRun', () => {
  let records: CallRecord[];
  const recordCall = async (record: CallRecord) => {
    records.push(record);
  };
  beforeEach(() => {
    records = [];
  });
  const priced = () =>
    new LlmGateway(
      { fake: fakeModel({ raw: { cost: 0.01 } }) },
      { recordCall },
    );

  it('tags the calls with the run id and sums what they spent', async () => {
    const gateway = priced();
    const { value, spent } = await gateway.withRun(
      { runId: 'r1' },
      async () => {
        await gateway.generate('fake', 'a');
        await gateway.generate('fake', 'b');
        return 'done';
      },
    );
    expect(value).toBe('done');
    expect(spent.calls).toBe(2);
    expect(spent.cost).toBeCloseTo(0.02);
    expect(records.map((r) => r.runId)).toEqual(['r1', 'r1']);
    await gateway.generate('fake', 'outside');
    expect(records[2].runId).toBeUndefined();
  });

  it('stops a run at its call limit before calling the model', async () => {
    const gateway = priced();
    const run = gateway.withRun({ runId: 'r2', maxCalls: 1 }, async () => {
      await gateway.generate('fake', 'a');
      await gateway.generate('fake', 'b');
    });
    await expect(run).rejects.toBeInstanceOf(RunBudgetExceededError);
    await expect(run).rejects.toMatchObject({
      limit: 'calls',
      spent: { calls: 1 },
    });
    expect(records).toHaveLength(1);
  });

  it('stops a run at its cost limit', async () => {
    const gateway = priced();
    await expect(
      gateway.withRun({ runId: 'r3', maxCost: 0.015 }, async () => {
        for (let i = 0; i < 5; i++) await gateway.generate('fake', 'x');
      }),
    ).rejects.toMatchObject({ limit: 'cost' });
    expect(records).toHaveLength(2);
  });

  it('keeps parallel runs apart', async () => {
    const gateway = priced();
    const [a, b] = await Promise.all([
      gateway.withRun({ runId: 'a' }, () => gateway.generate('fake', 'x')),
      gateway.withRun({ runId: 'b' }, async () => {
        await gateway.generate('fake', 'y');
        await gateway.generate('fake', 'z');
      }),
    ]);
    expect(a.spent.calls).toBe(1);
    expect(b.spent.calls).toBe(2);
  });
});

describe('LlmGateway.generateStructured', () => {
  const schema = z.object({ name: z.string(), age: z.number().nullable() });
  let records: CallRecord[];
  const recordCall = async (record: CallRecord) => {
    records.push(record);
  };

  beforeEach(() => {
    records = [];
  });

  function sequenceModel(
    steps: Array<{
      text: string;
      finish?: 'stop' | 'length' | 'content-filter';
    }>,
  ) {
    let call = 0;
    const prompts: unknown[] = [];
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        prompts.push(options.prompt);
        const step = steps[Math.min(call++, steps.length - 1)];
        const finish = step.finish ?? 'stop';
        return {
          content: [{ type: 'text', text: step.text }],
          finishReason: { unified: finish, raw: finish },
          usage: {
            inputTokens: {
              total: 10,
              noCache: 10,
              cacheRead: 0,
              cacheWrite: 0,
            },
            outputTokens: { total: 5, text: 5, reasoning: 0 },
          },
          warnings: [],
        };
      },
    });
    return { model, prompts, calls: () => call };
  }

  it('returns the object on the first valid answer', async () => {
    const { model } = sequenceModel([{ text: '{"name":"Ana","age":null}' }]);
    const gateway = new LlmGateway({ m: model }, { recordCall });

    const result = await gateway.generateStructured('m', 'who?', schema);

    expect(result.data).toEqual({ name: 'Ana', age: null });
    expect(result.attempts).toBe(1);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ status: 'ok', attempt: 1 });
  });

  it('retries with the error and succeeds on the second attempt', async () => {
    const { model, prompts, calls } = sequenceModel([
      { text: '{"name":"Ana","age":"thirty"}' },
      { text: '{"name":"Ana","age":30}' },
    ]);
    const gateway = new LlmGateway({ m: model }, { recordCall });

    const result = await gateway.generateStructured('m', 'who?', schema);

    expect(result.data).toEqual({ name: 'Ana', age: 30 });
    expect(result.attempts).toBe(2);
    expect(calls()).toBe(2);
    expect(records.map((r) => [r.attempt, r.status])).toEqual([
      [1, 'error'],
      [2, 'ok'],
    ]);
    // The second call carries the first answer and a correction request.
    expect(JSON.stringify(prompts[1])).toContain('not valid');
    expect(JSON.stringify(prompts[1])).toContain('thirty');
  });

  it('gives up after maxAttempts and reports "invalid"', async () => {
    const { model, calls } = sequenceModel([{ text: 'not json' }]);
    const gateway = new LlmGateway({ m: model }, { recordCall });

    const error = await gateway
      .generateStructured('m', 'who?', schema, { maxAttempts: 2 })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(StructuredOutputError);
    expect(error).toMatchObject({ reason: 'invalid', attempts: 2 });
    expect(calls()).toBe(2);
    expect(records).toHaveLength(2);
  });

  it('does not retry a truncated answer', async () => {
    const { model, calls } = sequenceModel([
      { text: '{"name":"An', finish: 'length' },
    ]);
    const gateway = new LlmGateway({ m: model }, { recordCall });

    await expect(
      gateway.generateStructured('m', 'who?', schema),
    ).rejects.toMatchObject({ reason: 'truncated', attempts: 1 });
    expect(calls()).toBe(1);
  });

  it('does not retry a blocked answer', async () => {
    const { model, calls } = sequenceModel([
      { text: '', finish: 'content-filter' },
    ]);
    const gateway = new LlmGateway({ m: model }, { recordCall });

    await expect(
      gateway.generateStructured('m', 'who?', schema),
    ).rejects.toMatchObject({ reason: 'refused', attempts: 1 });
    expect(calls()).toBe(1);
  });

  it('does not retry provider errors', async () => {
    const gateway = new LlmGateway({ m: failingModel('boom') }, { recordCall });

    await expect(
      gateway.generateStructured('m', 'who?', schema),
    ).rejects.toThrow('boom');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ status: 'error', attempt: 1 });
  });

  it('rejects an unknown model', async () => {
    const gateway = new LlmGateway({}, { recordCall });
    await expect(
      gateway.generateStructured('nope', 'x', schema),
    ).rejects.toBeInstanceOf(UnknownModelError);
  });
});

describe('provider error details', () => {
  it('records the status code and body of a provider failure', async () => {
    const records: CallRecord[] = [];
    const error = new APICallError({
      message: 'Provider returned error',
      url: 'https://example.test/v1/chat/completions',
      requestBodyValues: {},
      statusCode: 400,
      responseBody: '{"error":{"message":"response_format not supported"}}',
      isRetryable: false,
    });
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw error;
      },
    });
    const gateway = new LlmGateway(
      { m: model },
      {
        recordCall: async (r) => {
          records.push(r);
        },
      },
    );

    await expect(gateway.generate('m', 'x')).rejects.toBeDefined();
    expect(records[0].error).toContain('status 400');
    expect(records[0].error).toContain('response_format not supported');
  });
});

describe('provider in the call record', () => {
  it('records the upstream provider reported in the response body', async () => {
    const records: CallRecord[] = [];
    const model = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: 'text', text: 'ok' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
        response: { body: { provider: 'DeepInfra' } },
      },
    });
    const gateway = new LlmGateway(
      { m: model },
      {
        recordCall: async (r) => {
          records.push(r);
        },
      },
    );

    await gateway.generate('m', 'hi');

    expect(records[0].provider).toBe('DeepInfra');
  });
});

describe('LlmGateway.streamStructured', () => {
  let records: CallRecord[];
  const recordCall = async (record: CallRecord) => {
    records.push(record);
  };

  beforeEach(() => {
    records = [];
  });

  const schema = z.object({ answer: z.string() });
  const usage = {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 30, text: 20, reasoning: 10 },
  };

  /** A model that streams `pieces` as the text of one answer. */
  function streamingModel(...attempts: string[][]) {
    let call = 0;
    return new MockLanguageModelV4({
      doStream: async () => {
        const pieces = attempts[Math.min(call++, attempts.length - 1)];
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              { type: 'text-start', id: 't' },
              ...pieces.map((delta) => ({
                type: 'text-delta' as const,
                id: 't',
                delta,
              })),
              { type: 'text-end', id: 't' },
              {
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage,
              },
            ],
          }),
        };
      },
    });
  }

  async function collect<T>(events: AsyncIterable<T>) {
    const out: T[] = [];
    for await (const event of events) out.push(event);
    return out;
  }

  it('yields the answer as it grows, then the valid object', async () => {
    const gateway = new LlmGateway(
      { fake: streamingModel(['{"answer":"A ', 'lei ', 'diz"}']) },
      { recordCall },
    );

    const events = await collect(gateway.streamStructured('fake', 'q', schema));

    const partials = events
      .filter((e) => e.type === 'partial')
      .map((e) => e.partial.answer);
    expect(partials.length).toBeGreaterThan(1);
    expect(partials.at(-1)).toBe('A lei diz');
    const done = events.at(-1);
    expect(done).toMatchObject({
      type: 'done',
      result: { data: { answer: 'A lei diz' }, attempts: 1 },
    });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ status: 'ok', outputTokens: 30 });
  });

  it('yields reset before a new attempt when the first one was invalid', async () => {
    const gateway = new LlmGateway(
      {
        fake: streamingModel(
          ['{"answer":"incompleto", "x":'],
          ['{"answer":"certo"}'],
        ),
      },
      { recordCall },
    );

    const events = await collect(gateway.streamStructured('fake', 'q', schema));

    const types = events.map((e) => e.type);
    expect(types).toContain('reset');
    expect(types.indexOf('reset')).toBeLessThan(types.indexOf('done'));
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      result: { data: { answer: 'certo' }, attempts: 2 },
    });
    expect(records.map((r) => r.status)).toEqual(['error', 'ok']);
  });

  it('stops when the caller aborts', async () => {
    const gateway = new LlmGateway(
      { fake: streamingModel(['{"answer":"x"}']) },
      { recordCall },
    );
    const controller = new AbortController();
    controller.abort();

    await expect(
      collect(
        gateway.streamStructured('fake', 'q', schema, {
          signal: controller.signal,
        }),
      ),
    ).rejects.toThrow();
  });

  it('rejects an unknown model', async () => {
    const gateway = new LlmGateway({}, { recordCall });
    await expect(
      collect(gateway.streamStructured('nope', 'q', schema)),
    ).rejects.toBeInstanceOf(UnknownModelError);
  });
});

describe('LlmGateway.generateWithTools', () => {
  const usage = {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 5, text: 5, reasoning: 0 },
  };
  /** Answers each step in turn: a tool call, then text. */
  function scriptedModel(
    steps: Array<{ tool: string; input: unknown } | { text: string }>,
  ) {
    let i = 0;
    return new MockLanguageModelV4({
      doGenerate: async () => {
        const step = steps[Math.min(i++, steps.length - 1)];
        return 'tool' in step
          ? {
              content: [
                {
                  type: 'tool-call' as const,
                  toolCallId: `call-${i}`,
                  toolName: step.tool,
                  input: JSON.stringify(step.input),
                },
              ],
              finishReason: {
                unified: 'tool-calls' as const,
                raw: 'tool_calls',
              },
              usage,
              warnings: [],
            }
          : {
              content: [{ type: 'text' as const, text: step.text }],
              finishReason: { unified: 'stop' as const, raw: 'stop' },
              usage,
              warnings: [],
            };
      },
    });
  }
  const tools = (execute?: (input: unknown) => Promise<unknown>) => ({
    lookup_citation: {
      description: 'Reads a provision by its citation.',
      inputSchema: z.object({ citation: z.string() }),
      ...(execute ? { execute } : {}),
    },
  });

  it('returns the tool the model chose in one step, run when it has execute', async () => {
    const records: CallRecord[] = [];
    const execute = vi.fn(async () => 'text of the article');
    const gateway = new LlmGateway(
      {
        fake: scriptedModel([
          { tool: 'lookup_citation', input: { citation: 'art. 3 CTN' } },
        ]),
      },
      { recordCall: async (r) => void records.push(r) },
    );

    const result = await gateway.generateWithTools(
      'fake',
      'O que diz o art. 3 do CTN?',
      tools(execute),
    );

    expect(result.toolCalls).toEqual([
      {
        name: 'lookup_citation',
        input: { citation: 'art. 3 CTN' },
        output: 'text of the article',
      },
    ]);
    expect(records[0]).toMatchObject({
      status: 'ok',
      toolCalls: ['lookup_citation'],
      steps: 1,
    });
    expect(JSON.stringify(records[0])).not.toContain('art. 3 CTN');
  });

  it('runs the tool and lets the model answer from its result', async () => {
    const gateway = new LlmGateway(
      {
        fake: scriptedModel([
          { tool: 'lookup_citation', input: { citation: 'art. 3 CTN' } },
          { text: 'Tributo é toda prestação pecuniária compulsória.' },
        ]),
      },
      { recordCall: async () => {} },
    );

    const result = await gateway.generateWithTools(
      'fake',
      'O que é tributo?',
      tools(async () => 'Art. 3º Tributo é toda prestação...'),
      { maxSteps: 3 },
    );

    expect(result.text).toBe(
      'Tributo é toda prestação pecuniária compulsória.',
    );
    expect(result.toolCalls.map((c) => c.name)).toEqual(['lookup_citation']);
    expect(result.record).toMatchObject({ steps: 2, inputTokens: 20 });
  });

  it('reports an input that does not match the schema', async () => {
    const gateway = new LlmGateway(
      {
        fake: scriptedModel([{ tool: 'lookup_citation', input: { cite: 3 } }]),
      },
      { recordCall: async () => {} },
    );

    const result = await gateway.generateWithTools('fake', 'art. 3', tools());

    expect(result.toolCalls[0].name).toBe('lookup_citation');
    expect(result.toolCalls[0].output).toMatchObject({
      error: expect.any(String),
    });
  });
});
