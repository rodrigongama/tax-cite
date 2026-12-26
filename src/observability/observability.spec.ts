import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-base';
import { MockLanguageModelV4 } from 'ai/test';
import { lastValueFrom, of } from 'rxjs';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { LlmGateway, type CallRecord } from '../llm/llm-gateway.js';
import { promptLabel, promptVersion } from '../llm/prompt-version.js';
import {
  createCallTracer,
  generationAttributes,
  noTracer,
  type GenerationEvent,
} from './call-tracer.js';
import { maskDeep, maskPersonalData } from './personal-data.js';
import {
  currentTraceContent,
  setDefaultTraceContent,
  withTraceContent,
} from './trace-content.js';
import { TraceContentInterceptor } from './trace-content.interceptor.js';

function fakeModel(text = 'resposta') {
  return new MockLanguageModelV4({
    doGenerate: {
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 5, text: 5, reasoning: 0 },
      },
      warnings: [],
    },
  });
}

const record: CallRecord = {
  timestamp: '2026-12-26T10:00:00.000Z',
  model: 'deepseek-v4-flash',
  status: 'ok',
  ms: 1200,
  promptChars: 40,
  inputTokens: 100,
  outputTokens: 20,
  reasoningTokens: 0,
  cost: 0.0001,
  runId: 'review-1',
};

describe('maskPersonalData', () => {
  it('masks e-mails, CPFs and CNPJs, alphanumeric ones included', () => {
    const text =
      'Contato ana@escritorio.com.br, CPF 123.456.789-09 ou 12345678909, CNPJ 12.345.678/0001-95, 12ABC34501DE35 e 12.ABC.345/01DE-35.';
    expect(maskPersonalData(text)).toBe(
      'Contato [email], CPF [cpf] ou [cpf], CNPJ [cnpj], [cnpj] e [cnpj].',
    );
  });

  it('leaves legal citations, values and long keys alone', () => {
    const text =
      'LC 214/2025, art. 26, § 1º; R$ 1.234.567,89; chave 35503082212345678000195000000000000126100000000123';
    expect(maskPersonalData(text)).toBe(text);
  });

  it('masks every string inside a structure', () => {
    expect(
      maskDeep({ messages: [{ content: 'CPF 123.456.789-09' }], n: 3 }),
    ).toEqual({ messages: [{ content: 'CPF [cpf]' }], n: 3 });
  });
});

describe('trace content', () => {
  afterEach(() => setDefaultTraceContent('private'));

  it('is private unless the code says otherwise', () => {
    expect(currentTraceContent()).toBe('private');
    expect(withTraceContent('public', currentTraceContent)).toBe('public');
  });

  it('cannot be widened inside a private scope', () => {
    const inner = withTraceContent('private', () =>
      withTraceContent('public', currentTraceContent),
    );
    expect(inner).toBe('private');
  });

  it('can be made public for a process that reads only public data', () => {
    setDefaultTraceContent('public');
    expect(currentTraceContent()).toBe('public');
  });
});

describe('generationAttributes', () => {
  const event: GenerationEvent = {
    record,
    prompt: { name: 'answer', version: '1a2b3c4d' },
    input: 'Pergunta do cliente, CPF 123.456.789-09',
    output: { answer: 'Sim.' },
  };

  it('sends no text for a private call, only numbers', () => {
    const attributes = generationAttributes(event, 'private');
    expect(attributes.input).toBeUndefined();
    expect(attributes.output).toBeUndefined();
    expect(JSON.stringify(attributes)).not.toContain('Pergunta');
    expect(attributes).toMatchObject({
      model: 'deepseek-v4-flash',
      version: '1a2b3c4d',
      usageDetails: { input: 100, output: 20 },
      costDetails: { total: 0.0001 },
      metadata: { content: 'private', prompt: 'answer', runId: 'review-1' },
    });
  });

  it('sends masked text for a public call', () => {
    const attributes = generationAttributes(event, 'public');
    expect(attributes.input).toBe('Pergunta do cliente, CPF [cpf]');
    expect(attributes.output).toEqual({ answer: 'Sim.' });
  });

  it('marks a failed call and masks its message', () => {
    const attributes = generationAttributes(
      {
        record: {
          ...record,
          status: 'error',
          error: 'invalid JSON near "ana@x.com"',
        },
      },
      'private',
    );
    expect(attributes.level).toBe('ERROR');
    expect(attributes.statusMessage).toBe('invalid JSON near "[email]"');
  });
});

describe('Langfuse tracer', () => {
  it('is off without keys', () => {
    expect(createCallTracer({})).toBe(noTracer);
  });

  it('exports a private call without its prompt or answer', async () => {
    const exporter = new InMemorySpanExporter();
    const tracer = createCallTracer({}, exporter);
    const gateway = new LlmGateway(
      {
        private: fakeModel('resposta sobre o contrato'),
        public: fakeModel('resposta pública'),
      },
      { recordCall: async () => {}, tracer },
    );
    const prompt = promptVersion('answer', 'rules');

    await gateway.span('answer', () =>
      gateway.generate('private', 'contrato do cliente', { prompt }),
    );
    await withTraceContent('public', () =>
      gateway.generate('public', 'pergunta pública', { prompt }),
    );
    await gateway.flush();

    const spans = exporter.getFinishedSpans();
    const generation = (model: string) =>
      spans.find(
        (s) => s.attributes['langfuse.observation.model.name'] === model,
      )!;
    const all = JSON.stringify(spans.map((s) => s.attributes));
    expect(all).not.toContain('contrato do cliente');
    expect(all).not.toContain('resposta sobre o contrato');
    expect(generation('private').attributes).not.toHaveProperty(
      'langfuse.observation.input',
    );
    expect(generation('public').attributes).toMatchObject({
      'langfuse.observation.input': 'pergunta pública',
      'langfuse.observation.output': 'resposta pública',
    });

    // The private call is a child of the answer span, in the same trace.
    const parent = spans.find(
      (s) => s.attributes['langfuse.observation.type'] === 'span',
    );
    const child = generation('private');
    expect(child.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
    expect(child.spanContext().traceId).toBe(parent?.spanContext().traceId);
  });
});

describe('promptVersion', () => {
  it('changes with the text and is stable otherwise', () => {
    const a = promptVersion('answer', 'Regra 1', { type: 'object' });
    expect(promptVersion('answer', 'Regra 1', { type: 'object' })).toEqual(a);
    expect(
      promptVersion('answer', 'Regra 2', { type: 'object' }).version,
    ).not.toBe(a.version);
    expect(promptLabel(a)).toMatch(/^answer@[0-9a-f]{8}$/);
  });
});

describe('TraceContentInterceptor', () => {
  const contextFor = (user?: unknown) =>
    ({
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    }) as unknown as ExecutionContext;
  const handler: CallHandler = {
    handle: () => of(null).pipe(() => of(currentTraceContent())),
  };

  it('makes an anonymous request public and a keyed one private', async () => {
    const interceptor = new TraceContentInterceptor();
    await expect(
      lastValueFrom(interceptor.intercept(contextFor(), handler)),
    ).resolves.toBe('public');
    await expect(
      lastValueFrom(interceptor.intercept(contextFor({ id: 'k1' }), handler)),
    ).resolves.toBe('private');
  });
});
