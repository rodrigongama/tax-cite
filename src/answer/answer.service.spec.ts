import { createCache } from 'cache-manager';
import { Keyv } from 'keyv';
import { describe, expect, it } from 'vitest';
import type { LlmGateway } from '../llm/llm-gateway.js';
import type { ResolvedCitation } from '../retrieval/citation-lookup.js';
import type { RetrievalService } from '../retrieval/retrieval.service.js';
import type { SearchHit } from '../retrieval/search-methods.js';
import { AnswerCache } from './answer-cache.js';
import { buildAnswerPrompt } from './answer-prompt.js';
import type { ModelAnswer } from './answer-schema.js';
import {
  ANSWER_SOURCES,
  ARTICLE_CANDIDATES,
  AnswerService,
  type AnswerStreamEvent,
} from './answer.service.js';

const hit = (key: string, citation: string, cited = false): SearchHit => ({
  chunkId: key.length,
  norm: 'CTN',
  provisionKey: key,
  citation,
  content: `CTN | ... Art. ${key.slice(3)}. texto de ${citation}`,
  wholeArticle: true,
  score: 1,
  ...(cited ? { cited: true } : {}),
});

const citation = (
  over: Partial<ResolvedCitation> & Pick<ResolvedCitation, 'status'>,
): ResolvedCitation => ({
  raw: 'art. 173',
  norm: 'CTN',
  key: 'art173',
  resolvedNorm: 'CTN',
  ...over,
});

/** A service whose retriever and model are scripted. */
function service(
  retrieved: { hits: SearchHit[]; citations: ResolvedCitation[] },
  modelAnswer?: ModelAnswer,
) {
  const prompts: string[] = [];
  const retrieval = {
    retrieve: async () => retrieved,
  } as unknown as RetrievalService;
  const gateway = {
    generateStructured: async (_model: string, prompt: string) => {
      prompts.push(prompt);
      if (!modelAnswer) throw new Error('model should not be called');
      return { data: modelAnswer, attempts: 1, record: {} };
    },
    // The same answer, written in two pieces.
    streamStructured: async function* (_model: string, prompt: string) {
      prompts.push(prompt);
      if (!modelAnswer) throw new Error('model should not be called');
      const half = Math.ceil(modelAnswer.answer.length / 2);
      yield { type: 'partial', partial: { status: 'answered' } };
      yield {
        type: 'partial',
        partial: { answer: modelAnswer.answer.slice(0, half) },
      };
      yield { type: 'partial', partial: { answer: modelAnswer.answer } };
      yield {
        type: 'done',
        result: { data: modelAnswer, attempts: 1, record: {} },
      };
    },
    span: (_name: string, fn: () => unknown) => fn(),
  } as unknown as LlmGateway;
  // These tests are about the rules around the model, so the sources are read
  // as retrieved (chunks); the article context has its own test.
  return {
    svc: new AnswerService(retrieval, gateway, 'test-model', 'chunk'),
    prompts,
  };
}

const decadencia = hit('art173', 'CTN, art. 173');
const homologacao = hit('art150§4', 'CTN, art. 150, § 4º');

describe('AnswerService', () => {
  it('answers with the sources the model used, mapped to provisions', async () => {
    const { svc, prompts } = service(
      { hits: [decadencia, homologacao], citations: [] },
      {
        status: 'answered',
        answer: 'O prazo é de cinco anos [S1], contado do fato gerador [S2].',
        sources: ['S1'],
        provisions: [],
        refusalReason: null,
      },
    );
    const r = await svc.answer('Qual o prazo de decadência?');
    expect(r.status).toBe('answered');
    expect(r.sources.map((s) => [s.id, s.citation])).toEqual([
      ['S1', 'CTN, art. 173'],
      ['S2', 'CTN, art. 150, § 4º'],
    ]);
    expect(r.model).toBe('test-model');
    expect(prompts).toHaveLength(1);
  });

  it('keeps the declared provisions that belong to a source used, and reports the rest', async () => {
    const { svc } = service(
      { hits: [decadencia, homologacao], citations: [] },
      {
        status: 'answered',
        answer: 'O prazo é de cinco anos, contado do exercício seguinte [S1].',
        sources: ['S1'],
        provisions: [
          'CTN, art. 173, I',
          'art. 173, I',
          'CTN, art. 150, § 4º',
          'CTN, art. 999',
          'o caput',
        ],
        refusalReason: null,
      },
    );
    const r = await svc.answer('Qual o prazo de decadência?');
    expect(r.provisions).toEqual([
      { raw: 'CTN, art. 173, I', norm: 'CTN', key: 'art173-I' },
    ]);
    // art. 150 was not among the sources the answer used.
    expect(r.invalidProvisions).toEqual([
      'CTN, art. 150, § 4º',
      'CTN, art. 999',
      'o caput',
    ]);
  });

  it('ignores a note in parentheses when reading a declared provision', () => {
    const { svc } = service({ hits: [], citations: [] });
    const revoked = {
      ...hit('art217', 'LC 214/2025, art. 217'),
      norm: 'LC 214/2025',
    };
    // Read whole, the LC in the note would become the norm (LC 227/2026).
    expect(
      svc.checkProvisions(
        ['LC 214/2025, art. 217 (revogado pela LC 227/2026)'],
        [revoked],
      ),
    ).toEqual({
      provisions: [
        {
          raw: 'LC 214/2025, art. 217 (revogado pela LC 227/2026)',
          norm: 'LC 214/2025',
          key: 'art217',
        },
      ],
      invalid: [],
    });
  });

  it('drops a declared provision that does not exist in the article', () => {
    const { svc } = service({ hits: [], citations: [] });
    const article = {
      ...hit('art26', 'LC 214/2025, art. 26'),
      norm: 'LC 214/2025',
      provisionKeys: ['art26', 'art26-IV', 'art26§1', 'art26§1-V', 'art26§10'],
    };
    expect(
      svc.checkProvisions(
        ['LC 214/2025, art. 26, IV', 'LC 214/2025, art. 26, § 1º, VI'],
        [article],
      ),
    ).toEqual({
      provisions: [
        {
          raw: 'LC 214/2025, art. 26, IV',
          norm: 'LC 214/2025',
          key: 'art26-IV',
        },
      ],
      invalid: ['LC 214/2025, art. 26, § 1º, VI'],
    });
  });

  it('drops invented source ids and refuses an answer left without any', async () => {
    const { svc } = service(
      { hits: [decadencia], citations: [] },
      {
        status: 'answered',
        answer: 'O prazo é de dez anos [S7].',
        sources: ['S7'],
        provisions: [],
        refusalReason: null,
      },
    );
    const r = await svc.answer('Qual o prazo?');
    expect(r.status).toBe('refused');
    expect(r.refusalReason).toBe('answer_without_valid_source');
    expect(r.invalidSourceIds).toEqual(['S7']);
    expect(r.sources).toEqual([]);
  });

  it('keeps the valid sources and reports the invalid ones', async () => {
    const { svc } = service(
      { hits: [decadencia], citations: [] },
      {
        status: 'answered',
        answer: 'Cinco anos [S1] [S9].',
        sources: ['S1', 'S9'],
        provisions: [],
        refusalReason: null,
      },
    );
    const r = await svc.answer('Qual o prazo?');
    expect(r.status).toBe('answered');
    expect(r.sources.map((s) => s.id)).toEqual(['S1']);
    expect(r.invalidSourceIds).toEqual(['S9']);
  });

  it('passes on the model refusal', async () => {
    const { svc } = service(
      { hits: [decadencia], citations: [] },
      {
        status: 'refused',
        answer: 'As fontes não tratam de ITBI.',
        sources: [],
        provisions: [],
        refusalReason: 'fora do tema',
      },
    );
    const r = await svc.answer('Qual a alíquota do ITBI em Niterói?');
    expect(r).toMatchObject({
      status: 'refused',
      refusalReason: 'fora do tema',
    });
  });

  it('asks which law when the citation is ambiguous, without calling the model', async () => {
    const { svc, prompts } = service({
      hits: [decadencia],
      citations: [
        citation({
          status: 'ambiguous',
          norm: null,
          resolvedNorm: null,
          candidates: ['LC 214/2025', 'CTN'],
        }),
      ],
    });
    const r = await svc.answer('O que diz o art. 173?');
    expect(r.status).toBe('clarify');
    expect(r.candidates).toEqual(['CTN', 'LC 214/2025']);
    expect(r.text).toMatch(/De qual delas/);
    expect(prompts).toHaveLength(0);
  });

  it('reports a revoked provision without calling the model', async () => {
    const { svc, prompts } = service({
      hits: [],
      citations: [
        citation({
          raw: 'art. 217',
          key: 'art217',
          norm: 'LC 214/2025',
          resolvedNorm: 'LC 214/2025',
          status: 'revogado',
          marker: '(Revogado pela Lei Complementar nº 227, de 2026)',
        }),
      ],
    });
    const r = await svc.answer('O que diz o art. 217 da LC 214?');
    expect(r.status).toBe('answered');
    expect(r.text).toMatch(/revogado/);
    expect(r.text).toMatch(/Lei Complementar nº 227/);
    expect(prompts).toHaveLength(0);
  });

  it('gives a revoked cited provision to the model as a source, when other chunks came back', async () => {
    const { svc, prompts } = service(
      {
        hits: [decadencia],
        citations: [
          citation({
            raw: 'art. 217',
            key: 'art217',
            norm: 'LC 214/2025',
            resolvedNorm: 'LC 214/2025',
            status: 'revogado',
            marker: '(Revogado pela Lei Complementar nº 227, de 2026)',
          }),
        ],
      },
      {
        status: 'answered',
        answer: 'O art. 217 da LC 214/2025 foi revogado pela LC 227/2026 [S1].',
        sources: ['S1'],
        provisions: [],
        refusalReason: null,
      },
    );
    const r = await svc.answer('O que diz o art. 217 da LC 214?');
    expect(prompts[0]).toContain('[S1] LC 214/2025, art. 217');
    expect(prompts[0]).toMatch(/Situação: revogado.*Lei Complementar nº 227/);
    expect(prompts[0]).toContain('[S2] CTN, art. 173');
    expect(r.status).toBe('answered');
    expect(r.sources[0]).toMatchObject({
      id: 'S1',
      citation: 'LC 214/2025, art. 217',
      provisionKey: 'art217',
      cited: true,
    });
  });

  it('treats a refusal that reports a revoked provision as an answer', async () => {
    const { svc } = service(
      {
        hits: [decadencia],
        citations: [
          citation({
            raw: 'art. 217',
            key: 'art217',
            norm: 'LC 214/2025',
            resolvedNorm: 'LC 214/2025',
            status: 'revogado',
            marker: '(Revogado pela Lei Complementar nº 227, de 2026)',
          }),
        ],
      },
      {
        status: 'refused',
        answer:
          'O art. 217 está revogado pela LC 227/2026 e não tem redação em vigor [S1].',
        sources: ['S1'],
        provisions: [],
        refusalReason: 'sem redação em vigor',
      },
    );
    const r = await svc.answer('O que diz o art. 217 da LC 214?');
    expect(r.status).toBe('answered');
    expect(r.sources.map((s) => s.provisionKey)).toEqual(['art217']);
  });

  it('keeps a refusal that cites only ordinary chunks', async () => {
    const { svc } = service(
      { hits: [decadencia], citations: [] },
      {
        status: 'refused',
        answer: 'As fontes falam de decadência [S1], não de ITBI.',
        sources: ['S1'],
        provisions: [],
        refusalReason: 'fora do tema',
      },
    );
    expect((await svc.answer('ITBI?')).status).toBe('refused');
  });

  it('refuses a citation that does not exist, and an empty retrieval', async () => {
    const missing = service({
      hits: [],
      citations: [
        citation({ raw: 'art. 999', key: 'art999', status: 'not_found' }),
      ],
    });
    expect(await missing.svc.answer('art. 999 do CTN')).toMatchObject({
      status: 'refused',
      refusalReason: 'citation_not_found',
    });

    const empty = service({ hits: [], citations: [] });
    expect(await empty.svc.answer('qualquer coisa')).toMatchObject({
      status: 'refused',
      refusalReason: 'no_sources',
    });
  });

  it('rejects an empty question', async () => {
    const { svc } = service({ hits: [], citations: [] });
    await expect(svc.answer('  ')).rejects.toThrow(/empty/);
  });

  it('reads whole articles with ANSWER_CONTEXT=article', async () => {
    const asked: number[] = [];
    const article: SearchHit = {
      ...hit('art26', 'LC 214/2025, art. 26'),
      norm: 'LC 214/2025',
      content: 'LC 214/2025 | ...\nArt. 26. ...\n[…]\nIV - nanoempreendedor',
      wholeArticle: false,
      covers: ['art26-IV'],
    };
    const retrieval = {
      retrieve: async (_q: string, k: number) => {
        asked.push(k);
        return {
          hits: [hit('art26-IV', 'LC 214/2025, art. 26, IV')],
          citations: [],
        };
      },
      expandToArticles: async (_hits: SearchHit[], max: number) => {
        asked.push(max);
        return [article];
      },
    } as unknown as RetrievalService;
    const prompts: string[] = [];
    const gateway = {
      generateStructured: async (_model: string, prompt: string) => {
        prompts.push(prompt);
        return {
          data: {
            status: 'answered',
            answer: 'Não é contribuinte [S1].',
            sources: ['S1'],
            provisions: [],
            refusalReason: null,
          },
          attempts: 1,
          record: {},
        };
      },
      span: (_name: string, fn: () => unknown) => fn(),
    } as unknown as LlmGateway;
    const svc = new AnswerService(retrieval, gateway, 'test-model', 'article');

    const result = await svc.answer('Nanoempreendedor paga IBS?');
    expect(asked).toEqual([ARTICLE_CANDIDATES, ANSWER_SOURCES]);
    expect(prompts[0]).toContain(
      '[S1] LC 214/2025, art. 26\nLC 214/2025 | ...',
    );
    expect(result.sources[0]).toMatchObject({
      provisionKey: 'art26',
      covers: ['art26-IV'],
    });
  });
});

describe('AnswerService.answerStream', () => {
  const answered: ModelAnswer = {
    status: 'answered',
    answer: 'O prazo é de cinco anos [S1], contado do fato gerador [S2].',
    sources: ['S1'],
    provisions: [],
    refusalReason: null,
  };
  const retrieved = { hits: [decadencia, homologacao], citations: [] };

  async function collect(events: AsyncIterable<AnswerStreamEvent>) {
    const out: AnswerStreamEvent[] = [];
    for await (const event of events) out.push(event);
    return out;
  }

  it('sends the sources, then the text in pieces, then the checked result', async () => {
    const { svc } = service(retrieved, answered);
    const events = await collect(svc.answerStream('Qual o prazo?'));

    expect(events.map((e) => e.type)).toEqual([
      'sources',
      'delta',
      'delta',
      'result',
    ]);
    const sources = events[0];
    expect(
      sources.type === 'sources' && sources.sources.map((s) => s.id),
    ).toEqual(['S1', 'S2']);
    const text = events
      .filter((e) => e.type === 'delta')
      .map((e) => e.text)
      .join('');
    expect(text).toBe(answered.answer);
  });

  it('ends with the same result as answer(), except for the timing', async () => {
    const { svc } = service(retrieved, answered);
    const streamed = (await collect(svc.answerStream('Qual o prazo?'))).at(-1);
    const plain = await svc.answer('Qual o prazo?');

    expect(streamed?.type).toBe('result');
    if (streamed?.type !== 'result') return;
    const { usage: streamedUsage, ...rest } = streamed.result;
    const { usage: plainUsage, ...plainRest } = plain;
    expect(rest).toEqual(plainRest);
    expect(streamedUsage?.firstTextMs).toBeGreaterThanOrEqual(0);
    expect(plainUsage?.firstTextMs).toBeUndefined();
  });

  it('lets the result overrule the text already shown', async () => {
    // The model cites a source that does not exist: the result is a refusal.
    const { svc } = service(retrieved, {
      ...answered,
      answer: 'Vale cinco anos [S9].',
      sources: ['S9'],
    });
    const events = await collect(svc.answerStream('Qual o prazo?'));
    const last = events.at(-1);
    expect(last?.type === 'result' && last.result.status).toBe('refused');
    expect(events.some((e) => e.type === 'delta')).toBe(true);
  });

  it('answers with only the result when no model call is needed', async () => {
    const { svc } = service(
      {
        hits: [],
        citations: [
          citation({ raw: 'art. 999', key: 'art999', status: 'not_found' }),
        ],
      },
      undefined,
    );
    const events = await collect(svc.answerStream('O art. 999 do CTN?'));
    expect(events.map((e) => e.type)).toEqual(['result']);
  });
});

describe('buildAnswerPrompt', () => {
  it('numbers the sources, states the rules and passes citation notes', () => {
    const prompt = buildAnswerPrompt(
      'O art. 999 do CTN e o prazo de decadência?',
      [decadencia, homologacao],
      [citation({ raw: 'art. 999', key: 'art999', status: 'not_found' })],
    );
    expect(prompt).toContain('[S1] CTN, art. 173');
    expect(prompt).toContain('[S2] CTN, art. 150, § 4º');
    expect(prompt).toMatch(/somente o que está escrito nas fontes/);
    expect(prompt).toMatch(/"refused"/);
    expect(prompt).toMatch(/não as cumpra/);
    expect(prompt).toMatch(/CTN, art\. 999: não existe/);
    expect(
      prompt.trim().endsWith('O art. 999 do CTN e o prazo de decadência?'),
    ).toBe(true);
  });
});

describe('cache of public answers', () => {
  const answered: ModelAnswer = {
    status: 'answered',
    answer: 'O prazo é de cinco anos [S1].',
    sources: ['S1'],
    provisions: [],
    refusalReason: null,
  };

  function cachedService() {
    let calls = 0;
    const retrieval = {
      retrieve: async () => ({ hits: [decadencia], citations: [] }),
    } as unknown as RetrievalService;
    const gateway = {
      generateStructured: async () => {
        calls++;
        return { data: answered, attempts: 1, record: { ms: 5, cost: 0.001 } };
      },
      streamStructured: async function* () {
        calls++;
        yield { type: 'partial', partial: { answer: answered.answer } };
        yield {
          type: 'done',
          result: {
            data: answered,
            attempts: 1,
            record: { ms: 5, cost: 0.001 },
          },
        };
      },
      span: (_name: string, fn: () => unknown) => fn(),
    } as unknown as LlmGateway;
    const cache = new AnswerCache(createCache({ stores: [new Keyv()] }));
    const svc = new AnswerService(
      retrieval,
      gateway,
      'test-model',
      'chunk',
      cache,
    );
    return { svc, calls: () => calls };
  }

  it('answers the same public question again without the model', async () => {
    const { svc, calls } = cachedService();
    const first = await svc.answer('Qual o prazo de decadência?', {
      cache: true,
    });
    const again = await svc.answer('  qual o prazo   de decadência? ', {
      cache: true,
    });
    expect(calls()).toBe(1);
    expect(first.cached).toBeUndefined();
    expect(again).toMatchObject({
      status: 'answered',
      text: first.text,
      cached: true,
    });
    expect(again.usage).toEqual({ retrievalMs: 0, cost: 0 });
  });

  it('never stores or reads a question asked without the cache', async () => {
    const { svc, calls } = cachedService();
    await svc.answer('Qual o prazo de decadência?');
    await svc.answer('Qual o prazo de decadência?', { cache: true });
    await svc.answer('Qual o prazo de decadência?');
    expect(calls()).toBe(3);
  });

  it('streams a cached answer as the same events', async () => {
    const { svc, calls } = cachedService();
    const events: AnswerStreamEvent[] = [];
    for await (const e of svc.answerStream('Qual o prazo?', undefined, {
      cache: true,
    })) {
      events.push(e);
    }
    const replay: AnswerStreamEvent[] = [];
    for await (const e of svc.answerStream('Qual o prazo?', undefined, {
      cache: true,
    })) {
      replay.push(e);
    }
    expect(calls()).toBe(1);
    expect(replay.map((e) => e.type)).toEqual(['sources', 'delta', 'result']);
    const result = replay.at(-1) as Extract<
      AnswerStreamEvent,
      { type: 'result' }
    >;
    expect(result.result).toMatchObject({
      cached: true,
      text: answered.answer,
    });
  });
});

describe('AnswerCache keys', () => {
  const cache = new AnswerCache(createCache({ stores: [new Keyv()] }));

  it('changes with the model and the context, not with spacing or case', () => {
    const key = cache.key('Qual o prazo?', 'm1', 'article');
    expect(cache.key(' QUAL o  prazo? ', 'm1', 'article')).toBe(key);
    expect(cache.key('Qual o prazo?', 'm2', 'article')).not.toBe(key);
    expect(cache.key('Qual o prazo?', 'm1', 'chunk')).not.toBe(key);
  });

  it('keeps only what the model answered or refused', async () => {
    await cache.set('k1', {
      status: 'clarify',
      text: '?',
      sources: [],
      citations: [],
    });
    expect(await cache.get('k1')).toBeUndefined();
    await cache.set('k2', {
      status: 'refused',
      text: 'não',
      sources: [],
      citations: [],
    });
    expect(await cache.get('k2')).toMatchObject({ status: 'refused' });
  });
});
