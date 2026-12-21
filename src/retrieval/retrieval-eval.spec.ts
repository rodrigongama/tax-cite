import { describe, expect, it } from 'vitest';
import { parseSource } from '../ingestion/ingest-norms.js';
import { NORM_SOURCES, loadSource } from '../ingestion/norm-sources.js';
import {
  QUESTION_STYLES,
  allRelevantRank,
  computeMetrics,
  firstRelevantRank,
  hitMatches,
  isWithin,
  loadQuestions,
  parseRef,
  type QuestionResult,
  runRetrievalEval,
} from './retrieval-eval.js';
import type { SearchHit } from './search-methods.js';

const hit = (
  norm: string,
  provisionKey: string,
  wholeArticle = false,
): SearchHit => ({
  chunkId: 0,
  norm,
  provisionKey,
  citation: `${norm} ${provisionKey}`,
  content: '',
  wholeArticle,
  score: 0,
});

describe('answer key matching', () => {
  it('treats descendants as part of a provision, but not similar numbers', () => {
    expect(isWithin('art11-X-a-1', 'art11-X')).toBe(true);
    expect(isWithin('art11§9', 'art11')).toBe(true);
    expect(isWithin('art11-X', 'art11-X')).toBe(true);
    expect(isWithin('art110', 'art11')).toBe(false);
    expect(isWithin('art11-XI', 'art11-X')).toBe(false);
  });

  it('counts a whole-article chunk for a part of that article, not a split caput', () => {
    const ref = parseRef('CTN:art135-III');
    expect(hitMatches(hit('CTN', 'art135', true), ref)).toBe(true);
    expect(hitMatches(hit('CTN', 'art135', false), ref)).toBe(false);
    expect(hitMatches(hit('LC 214/2025', 'art135-III'), ref)).toBe(false);
  });

  it('ignores the suffix given to duplicated keys', () => {
    expect(
      hitMatches(
        hit('LC 214/2025', 'art444§4-II~2'),
        parseRef('LC 214/2025:art444§4'),
      ),
    ).toBe(true);
  });

  it('tells lettered articles from items', () => {
    expect(isWithin('art155-A', 'art155')).toBe(false);
    expect(isWithin('art155-A§1', 'art155-A')).toBe(true);
    expect(isWithin('art135-III', 'art135')).toBe(true);
    expect(isWithin('art11-V', 'art11')).toBe(true);
  });

  it('with requireAll, ranks a question by its last expected provision', () => {
    const hits = [
      hit('CTN', 'art173'),
      hit('CTN', 'art1'),
      hit('CTN', 'art150§4'),
    ];
    expect(allRelevantRank(hits, ['CTN:art173', 'CTN:art150§4'])).toBe(3);
    expect(allRelevantRank(hits, ['CTN:art173', 'CTN:art138'])).toBeNull();
  });

  it('splits refs on the last colon', () => {
    expect(parseRef('LC 214/2025:art11§9')).toEqual({
      norm: 'LC 214/2025',
      key: 'art11§9',
    });
  });

  it('finds the rank of the first relevant hit', () => {
    const hits = [
      hit('CTN', 'art201'),
      hit('CTN', 'art174'),
      hit('CTN', 'art173'),
    ];
    expect(firstRelevantRank(hits, ['CTN:art173'])).toBe(3);
    expect(firstRelevantRank(hits, ['CTN:art173', 'CTN:art174'])).toBe(2);
    expect(firstRelevantRank(hits, ['CTN:art3'])).toBeNull();
  });
});

describe('metrics', () => {
  const result = (rank: number | null): QuestionResult => ({
    id: 'x',
    style: 'juridica',
    question: '',
    rank,
    top: [],
  });

  it('matches the lesson example: first relevant at 1, 3, 6 and 2 gives MRR 0.5', () => {
    const m = computeMetrics([1, 3, 6, 2].map(result));
    expect(m.mrr).toBeCloseTo(0.5, 2);
    expect(m.recallAt5).toBe(0.75); // rank 6 is outside the top 5
  });

  it('counts a miss as zero in both metrics', () => {
    expect(computeMetrics([result(1), result(null)])).toEqual({
      questions: 2,
      recallAt5: 0.5,
      mrr: 0.5,
    });
  });

  it('splits the report by style', async () => {
    const report = await runRetrievalEval(
      [
        {
          id: 'a',
          style: 'juridica',
          question: 'q1',
          expected: ['CTN:art173'],
        },
        { id: 'b', style: 'leiga', question: 'q2', expected: ['CTN:art3'] },
      ],
      async () => [hit('CTN', 'art173')],
    );
    expect(report.byStyle.juridica.recallAt5).toBe(1);
    expect(report.byStyle.leiga.recallAt5).toBe(0);
    expect(report.overall.mrr).toBe(0.5);
  });
});

describe('evals/retrieval/questions.json', () => {
  const questions = loadQuestions('evals/retrieval/questions.json');

  it('has 100 questions covering every style', () => {
    expect(questions).toHaveLength(100);
    for (const style of QUESTION_STYLES) {
      expect(questions.some((q) => q.style === style)).toBe(true);
    }
  });

  // A typo in a key would count as a miss forever, so check every key against
  // the real texts, and that the provision is in force (has an indexed wording).
  it('points only to provisions in force in the parsed corpus', () => {
    const inForce = new Set<string>();
    for (const source of NORM_SOURCES) {
      const { provisions } = parseSource(loadSource('data', source));
      for (const p of provisions) {
        if (p.status === 'vigente' && p.text)
          inForce.add(`${source.shortName}:${p.key}`);
      }
    }
    const unknown = questions
      .flatMap((q) => [
        ...q.expected,
        ...(q.acceptable ?? []),
        ...(q.trap ?? []),
      ])
      .filter((ref) => !inForce.has(ref));
    expect(unknown).toEqual([]);
  });
});
