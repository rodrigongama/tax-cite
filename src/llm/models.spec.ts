import { generateText } from 'ai';
import { z } from 'zod';
import { LlmGateway } from './llm-gateway.js';
import { DEEPSEEK_ROUTING, createModels } from './models.js';

function modelIds(env: NodeJS.ProcessEnv) {
  return Object.fromEntries(
    Object.entries(createModels(env)).map(([alias, model]) => [
      alias,
      (model as { modelId: string }).modelId,
    ]),
  );
}

describe('createModels', () => {
  it('uses the OpenRouter models when the key is set', () => {
    expect(modelIds({ OPENROUTER_API_KEY: 'key' })).toEqual({
      'deepseek-v4-flash': 'deepseek/deepseek-v4-flash-0731',
      'claude-sonnet-5.5': 'anthropic/claude-sonnet-5.5',
      'gpt-5.6-luna': 'openai/gpt-5.6-luna',
    });
  });

  it('falls back to the local Ollama model without the key', () => {
    expect(modelIds({})).toEqual({ 'qwen3-8b-local': 'qwen3:8b' });
  });
});

describe('DeepSeek routing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the provider routing and the JSON schema, and reads the provider back', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init: { body: string }) => {
        bodies.push(JSON.parse(init.body));
        return new Response(
          JSON.stringify({
            id: 'x',
            model: 'deepseek/deepseek-v4-flash-0731',
            provider: 'DeepInfra',
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                message: { role: 'assistant', content: '{"ok":true}' },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const gateway = new LlmGateway(
      createModels({ OPENROUTER_API_KEY: 'key' }),
      { recordCall: async () => {} },
    );
    const result = await gateway.generateStructured(
      'deepseek-v4-flash',
      'hi',
      z.object({ ok: z.boolean() }),
    );

    expect(result.data).toEqual({ ok: true });
    expect(result.record.provider).toBe('DeepInfra');
    expect(bodies[0].provider).toEqual(DEEPSEEK_ROUTING);
    expect(bodies[0].provider).toMatchObject({ zdr: true });
    expect(bodies[0].model).toBe('deepseek/deepseek-v4-flash-0731');
    expect(bodies[0].response_format).toMatchObject({ type: 'json_schema' });
  });

  it("does not add DeepSeek's routing to the other models", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init: { body: string }) => {
        bodies.push(JSON.parse(init.body));
        return new Response(
          JSON.stringify({
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                message: { role: 'assistant', content: 'hi' },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const model = createModels({ OPENROUTER_API_KEY: 'key' })[
      'claude-sonnet-5.5'
    ];
    await generateText({ model, prompt: 'hi' });

    expect(bodies[0].provider).toEqual({ require_parameters: true });
  });

  it('sends per-call routing and reasoning effort in the request', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init: { body: string }) => {
        bodies.push(JSON.parse(init.body));
        return new Response(
          JSON.stringify({
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                message: { role: 'assistant', content: '{"ok":true}' },
              },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    const gateway = new LlmGateway(
      createModels({ OPENROUTER_API_KEY: 'key' }),
      { recordCall: async () => {} },
    );
    const result = await gateway.generateStructured(
      'deepseek-v4-flash',
      'hi',
      z.object({ ok: z.boolean() }),
      {
        reasoning: 'low',
        routing: { only: ['deepinfra/fp8'], allow_fallbacks: false },
      },
    );

    expect(bodies[0].reasoning_effort).toBe('low');
    // Per-call routing is merged over the default, so zero retention stays.
    expect(bodies[0].provider).toMatchObject({
      only: ['deepinfra/fp8'],
      allow_fallbacks: false,
      zdr: true,
    });
    expect(result.record.reasoning).toBe('low');
  });
});
