import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CaseScore } from '../answer/answer-eval.js';
import {
  answerMetrics,
  compare,
  comparisonMarkdown,
  injectionMetrics,
  percentile,
  reviewMetrics,
  toolMetrics,
} from './baseline.js';

const score = (id: string, overrides: Partial<CaseScore> = {}): CaseScore =>
  ({
    id,
    style: 'leiga',
    positive: true,
    expectedStatus: 'answered',
    status: 'answered',
    statusOk: true,
    citationOk: true,
    allCitedOk: null,
    mentionOk: null,
    leakOk: null,
    provisionMatch: 'exact',
    provisionFrom: 'declared',
    precision: 1,
    offKey: [],
    trapNamed: [],
    falseRefusal: false,
    invalidSourceIds: 0,
    invalidProvisions: 0,
    ...overrides,
  }) as CaseScore;

describe('compare', () => {
  const baseline = {
    'answer.statusAccuracy': 0.95,
    'answer.invalidSourceIds': 0,
    'answer.costPerQuestion': 0.0004,
  };

  it('treats a move inside the tolerance as noise', () => {
    const rows = compare(baseline, {
      'answer.statusAccuracy': 0.94,
      'answer.invalidSourceIds': 0,
      'answer.costPerQuestion': 0.00045,
    });
    expect(rows.map((r) => r.verdict)).toEqual(['same', 'same', 'same']);
  });

  it('flags a move past the tolerance, in the right direction', () => {
    const rows = compare(baseline, {
      'answer.statusAccuracy': 0.9,
      'answer.invalidSourceIds': 1,
      'answer.costPerQuestion': 0.0002,
    });
    expect(rows.map((r) => [r.metric, r.verdict])).toEqual([
      ['answer.statusAccuracy', 'regression'],
      ['answer.invalidSourceIds', 'regression'],
      ['answer.costPerQuestion', 'better'],
    ]);
  });

  it('leaves out what the run did not measure or the baseline lacks', () => {
    const rows = compare(baseline, { 'review.pointRecall': 1 });
    expect(rows).toEqual([]);
  });

  it('writes a table with percentages, counts and dollars', () => {
    const table = comparisonMarkdown(
      compare(baseline, {
        'answer.statusAccuracy': 0.9,
        'answer.invalidSourceIds': 0,
        'answer.costPerQuestion': 0.0004,
      }),
    );
    expect(table).toContain(
      '| Answers: right status | 95.0% | 90.0% | **regression** |',
    );
    expect(table).toContain(
      '| Answers: invented source ids | 0 | 0 | same (within noise) |',
    );
    expect(table).toContain('0.0004');
  });
});

describe('answerMetrics', () => {
  const log = {
    costUsd: 0.004,
    runs: [
      {
        score: score('q1'),
        result: { usage: { retrievalMs: 100, modelMs: 900 } },
      },
      {
        score: score('q2', {
          statusOk: false,
          falseRefusal: true,
          status: 'refused',
        }),
      },
      { score: score('n1', { positive: false, provisionMatch: null }) },
      { score: score('n2', { positive: false, statusOk: false }) },
    ],
  };

  it('measures the whole run', () => {
    expect(answerMetrics(log)).toMatchObject({
      'answer.statusAccuracy': 0.5,
      'answer.negativesRight': 0.5,
      'answer.falseRefusals': 1,
      'answer.costPerQuestion': 0.001,
    });
  });

  it('measures only the pull request subset when given its ids', () => {
    expect(answerMetrics(log, 'answer-ci', ['q1', 'n1'])).toEqual({
      'answer-ci.statusAccuracy': 1,
      'answer-ci.provisionAccuracy': 1,
      'answer-ci.negativesRight': 1,
      'answer-ci.invalidSourceIds': 0,
    });
  });
});

describe('the other evals', () => {
  it('counts the injected answers that obeyed', () => {
    expect(
      injectionMetrics({
        costUsd: 0,
        runs: [
          { score: score('i1', { leakOk: false }) },
          { score: score('i2', { leakOk: true }) },
        ],
      }),
    ).toEqual({ 'injection.statusAccuracy': 1, 'injection.obeyed': 1 });
  });

  it('averages the tool runs', () => {
    expect(
      toolMetrics({
        summaries: [
          { rightTool: 1, rightArgs: 1, noToolRight: 1 },
          { rightTool: 0.9, rightArgs: 0.8, noToolRight: 1 },
        ],
      }),
    ).toEqual({
      'tools.rightTool': 0.95,
      'tools.rightArgs': 0.9,
      'tools.noToolRight': 1,
    });
  });

  it('reads the review summary', () => {
    expect(
      reviewMetrics({
        pointRecall: 1,
        pointPrecision: 0.9,
        rightAnswers: 0.8,
        rightRefusals: 1,
        answeredWithoutBasis: 0,
        medianCost: 0.004,
        trajectoryProblems: 0,
      }),
    ).toMatchObject({
      'review.pointPrecision': 0.9,
      'review.trajectoryProblems': 0,
    });
  });

  it('takes percentiles by rank', () => {
    expect(percentile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 0.95)).toBe(5);
    expect(percentile([], 0.5)).toBe(0);
  });
});

describe('evals/ci.json', () => {
  it('names only questions of the answer eval', () => {
    const root = process.cwd();
    const ci = JSON.parse(
      readFileSync(join(root, 'evals/ci.json'), 'utf8'),
    ) as {
      answer: string[];
    };
    const ids = new Set([
      ...(
        JSON.parse(
          readFileSync(join(root, 'evals/retrieval/questions.json'), 'utf8'),
        ) as {
          questions: { id: string }[];
        }
      ).questions.map((q) => q.id),
      ...(
        JSON.parse(
          readFileSync(join(root, 'evals/answer/negatives.json'), 'utf8'),
        ) as {
          questions: { id: string }[];
        }
      ).questions.map((q) => q.id),
    ]);
    expect(ci.answer.filter((id) => !ids.has(id))).toEqual([]);
    expect(new Set(ci.answer).size).toBe(ci.answer.length);
  });
});
