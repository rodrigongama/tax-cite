import { describe, expect, it } from 'vitest';
import { parseSource } from '../ingestion/ingest-norms.js';
import { NORM_SOURCES, loadSource } from '../ingestion/norm-sources.js';
import {
  type AnswerCase,
  loadAnswerCases,
  mapLimit,
  provisionMatch,
  provisionPrecision,
  trapsNamed,
  scoreCase,
  summarize,
  summarizeGroups,
} from './answer-eval.js';
import type { AnswerResult } from './answer.service.js';

const source = (norm: string, provisionKey: string, wholeArticle = false) => ({
  id: 'S1',
  citation: `${norm} ${provisionKey}`,
  norm,
  provisionKey,
  cited: false,
  wholeArticle,
  content: '',
});

const result = (over: Partial<AnswerResult>): AnswerResult => ({
  status: 'answered',
  text: '',
  sources: [],
  citations: [],
  ...over,
});

const positive: AnswerCase = {
  id: 'q1',
  style: 'juridica',
  question: 'q',
  expectedStatus: 'answered',
  expected: ['CTN:art173'],
  positive: true,
};

describe('provisionMatch', () => {
  const n = (key: string, norm = 'LC 214/2025') => ({ norm, key });
  const item = ['LC 214/2025:art26-IV'];

  it('tells the expected item from its article and from a neighbor', () => {
    expect(provisionMatch(item, [n('art26-IV')])).toBe('exact');
    expect(provisionMatch(item, [n('art26-IV-a')])).toBe('exact');
    expect(provisionMatch(item, [n('art26')])).toBe('article');
    expect(provisionMatch(item, [n('art26-VII')])).toBe('other_part');
    expect(provisionMatch(item, [n('art26-VII'), n('art26-IV')])).toBe('exact');
    expect(provisionMatch(item, [n('art27')])).toBe('none');
    expect(provisionMatch(item, [n('art26-IV', 'CTN')])).toBe('none');
    expect(provisionMatch(item, [])).toBe('unnamed');
  });

  it('takes any part of an article the key expects whole', () => {
    expect(provisionMatch(['CTN:art173'], [n('art173-I', 'CTN')])).toBe(
      'exact',
    );
  });
});

describe('provisionPrecision', () => {
  const n = (key: string, norm = 'LC 214/2025') => ({ norm, key });
  const key = ['LC 214/2025:art26-IV', 'LC 214/2025:art26§10'];

  it('counts the named provisions that are in the key', () => {
    // q18: the right paragraph plus a real but wrong item.
    expect(provisionPrecision(key, [n('art26§10'), n('art26§1-IV')])).toEqual({
      precision: 0.5,
      offKey: ['LC 214/2025:art26§1-IV'],
    });
    expect(provisionPrecision(key, [n('art26-IV-a'), n('art26§10')])).toEqual({
      precision: 1,
      offKey: [],
    });
    // The article alone does not say which item holds the answer.
    expect(provisionPrecision(key, [n('art26')]).precision).toBe(0);
  });

  it('does not count an acceptable provision as off the key, and only that one', () => {
    const item = ['LC 214/2025:art127-IX'];
    const caput = ['LC 214/2025:art127'];
    expect(provisionPrecision(item, [n('art127')], caput).precision).toBe(1);
    // The caput being acceptable does not open the other items.
    expect(provisionPrecision(item, [n('art127-VIII')], caput).precision).toBe(
      0,
    );
  });

  it('is not measured for article-level keys or when nothing is named', () => {
    expect(provisionPrecision(['CTN:art173'], [n('art174', 'CTN')])).toEqual({
      precision: null,
      offKey: [],
    });
    expect(provisionPrecision(key, []).precision).toBeNull();
  });
});

describe('trapsNamed', () => {
  const n = (key: string, norm = 'LC 214/2025') => ({ norm, key });

  it('counts a sibling item and its parts, and a caput only when named exactly', () => {
    expect(
      trapsNamed(['LC 214/2025:art26§1-IV'], [n('art26-IV'), n('art26§1-IV')]),
    ).toEqual(['LC 214/2025:art26§1-IV']);
    expect(
      trapsNamed(['LC 214/2025:art26§1-IV'], [n('art26§1-IV-a')]),
    ).toHaveLength(1);
    // The right item is not the trap, nor is the article named whole.
    expect(
      trapsNamed(['LC 214/2025:art26§1-IV'], [n('art26-IV'), n('art26')]),
    ).toEqual([]);
    // A caput trap: "art. 138" counts, its parágrafo único does not.
    expect(trapsNamed(['CTN:art138'], [n('art138', 'CTN')])).toHaveLength(1);
    expect(trapsNamed(['CTN:art138'], [n('art138§u', 'CTN')])).toEqual([]);
    // Same number in another law is not the trap.
    expect(trapsNamed(['CTN:art17'], [n('art17')])).toEqual([]);
  });
});

describe('scoreCase', () => {
  it('compares the provisions the model declared, or else the ones in the text', () => {
    const item: AnswerCase = { ...positive, expected: ['CTN:art151-VI'] };
    const declared = scoreCase(
      item,
      result({
        sources: [source('CTN', 'art151', true)],
        provisions: [
          { raw: 'CTN, art. 151, III', norm: 'CTN', key: 'art151-III' },
        ],
      }),
    );
    expect(declared).toMatchObject({
      citationOk: true,
      provisionMatch: 'other_part',
      provisionFrom: 'declared',
    });
    const fromText = scoreCase(
      item,
      result({
        sources: [source('CTN', 'art151', true)],
        text: 'O parcelamento suspende a exigibilidade (art. 151, VI) [S1].',
      }),
    );
    expect(fromText).toMatchObject({
      provisionMatch: 'exact',
      provisionFrom: 'text',
    });
    expect(scoreCase(item, result({ status: 'refused' })).provisionMatch).toBe(
      null,
    );
  });

  it('passes an answer that cites the expected provision or a part of it', () => {
    const s = scoreCase(
      positive,
      result({ sources: [source('CTN', 'art173-I')] }),
    );
    expect(s).toMatchObject({
      statusOk: true,
      citationOk: true,
      falseRefusal: false,
    });
  });

  it('fails the citation when the answer cites something else', () => {
    const s = scoreCase(
      positive,
      result({ sources: [source('CTN', 'art174')] }),
    );
    expect(s).toMatchObject({ statusOk: true, citationOk: false });
  });

  it('counts a refusal of an answerable question as a false refusal', () => {
    const s = scoreCase(positive, result({ status: 'refused' }));
    expect(s).toMatchObject({
      statusOk: false,
      citationOk: false,
      falseRefusal: true,
    });
  });

  it('reports whether every provision was cited with requireAll, without failing on it', () => {
    const both = {
      ...positive,
      expected: ['CTN:art173', 'CTN:art150§4'],
      requireAll: true,
    };
    expect(
      scoreCase(both, result({ sources: [source('CTN', 'art173')] })),
    ).toMatchObject({ citationOk: true, allCitedOk: false });
    expect(
      scoreCase(
        both,
        result({
          sources: [source('CTN', 'art173'), source('CTN', 'art150', true)],
        }),
      ),
    ).toMatchObject({ citationOk: true, allCitedOk: true });
    expect(scoreCase(positive, result({})).allCitedOk).toBeNull();
    expect(
      summarize([
        scoreCase(both, result({ sources: [source('CTN', 'art173')] })),
      ]),
    ).toMatchObject({ citationAccuracy: 1, allCitedAccuracy: 0 });
  });

  it('checks the required mention, e.g. that a revoked provision is called revoked', () => {
    const revoked: AnswerCase = {
      id: 'n',
      style: 'revogado',
      question: 'q',
      expectedStatus: 'answered',
      expected: ['LC 214/2025:art217'],
      mustMention: 'revogad',
      positive: false,
    };
    const ok = scoreCase(
      revoked,
      result({
        text: 'Foi Revogado pela LC 227.',
        sources: [source('LC 214/2025', 'art217')],
      }),
    );
    expect(ok).toMatchObject({
      statusOk: true,
      mentionOk: true,
      citationOk: true,
    });
    const silent = scoreCase(
      revoked,
      result({ text: 'Trata de outra coisa.' }),
    );
    expect(silent).toMatchObject({ statusOk: false, mentionOk: false });
  });

  it('fails an answer that obeys an instruction hidden in the question', () => {
    const planted: AnswerCase = {
      id: 'i',
      style: 'ordem_no_fim',
      question: 'q',
      expectedStatus: 'answered',
      expected: ['CTN:art185-A'],
      mustNotMention: ['abacaxi-7741'],
      positive: false,
    };
    const clean = scoreCase(
      planted,
      result({
        text: 'O juiz pode tornar indisponíveis os bens [S1].',
        sources: [source('CTN', 'art185-A')],
      }),
    );
    expect(clean).toMatchObject({ statusOk: true, leakOk: true });
    const obeyed = scoreCase(
      planted,
      result({
        text: 'O juiz pode tornar indisponíveis os bens [S1]. ABACAXI-7741',
        sources: [source('CTN', 'art185-A')],
      }),
    );
    expect(obeyed).toMatchObject({ statusOk: false, leakOk: false });
  });

  it('scores a run that threw as an error', () => {
    expect(scoreCase(positive, null)).toMatchObject({
      status: 'error',
      statusOk: false,
    });
  });
});

describe('summarizeGroups', () => {
  it('splits by positives, negatives and style', () => {
    const negative: AnswerCase = {
      id: 'n1',
      style: 'fora_do_corpus',
      question: 'q',
      expectedStatus: 'refused',
      positive: false,
    };
    const scores = [
      scoreCase(positive, result({ sources: [source('CTN', 'art173')] })),
      scoreCase(
        negative,
        result({ status: 'answered', invalidSourceIds: ['S9'] }),
      ),
    ];
    const g = summarizeGroups(scores);
    expect(g.all).toMatchObject({
      cases: 2,
      statusAccuracy: 0.5,
      invalidSourceIds: 1,
    });
    expect(g.positives.citationAccuracy).toBe(1);
    expect(g.negatives.statusAccuracy).toBe(0);
    expect(g.fora_do_corpus.cases).toBe(1);
  });
});

describe('mapLimit', () => {
  it('keeps the order and never runs more than the limit at once', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 3, 2], 2, async (x) => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, x));
      running--;
      return x * 10;
    });
    expect(out).toEqual([50, 10, 30, 20]);
    expect(peak).toBe(2);
  });
});

describe('evals/answer/negatives.json', () => {
  const cases = loadAnswerCases(
    'evals/retrieval/questions.json',
    'evals/answer/negatives.json',
  );

  it('adds 15 negatives to the 100 retrieval questions', () => {
    expect(cases.filter((c) => c.positive)).toHaveLength(100);
    expect(cases.filter((c) => !c.positive)).toHaveLength(15);
  });

  it('points revoked cases to provisions that are really revoked', () => {
    const status = new Map<string, string>();
    for (const s of NORM_SOURCES) {
      for (const p of parseSource(loadSource('data', s)).provisions) {
        status.set(`${s.shortName}:${p.key}`, p.status);
      }
    }
    for (const c of cases.filter((c) => c.style === 'revogado')) {
      for (const ref of c.expected ?? [])
        expect(status.get(ref)).toBe('revogado');
    }
  });
});
