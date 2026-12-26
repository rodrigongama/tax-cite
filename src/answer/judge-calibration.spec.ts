import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FaithfulnessCase } from './faithfulness.js';
import {
  calibrate,
  judgeVerdicts,
  labelProblems,
  loadLabels,
  sampleForLabels,
  type LabeledCase,
  type Labels,
} from './judge-calibration.js';

const labeled = (
  id: string,
  faithful: boolean | null,
  status: 'todo' | 'done' = faithful === null ? 'todo' : 'done',
): LabeledCase => ({
  id,
  style: 'leiga',
  question: 'Pergunta?',
  answer: 'Resposta [S1].',
  sources: [{ id: 'S1', citation: 'CTN, art. 3º', content: 'Tributo é...' }],
  status,
  faithful,
  unsupported: [],
  notes: '',
});

const labels = (cases: LabeledCase[]): Labels => ({
  description: '',
  log: 'logs/answer-eval.json',
  cases,
});

describe('calibrate', () => {
  it('trusts a judge that agrees with the person', () => {
    const l = labels([
      labeled('q1', true),
      labeled('q2', true),
      labeled('q3', false),
      labeled('q4', null),
    ]);
    const c = calibrate(l, { q1: true, q2: true, q3: false, q4: true });
    expect(c).toMatchObject({
      cases: 3,
      agreement: 1,
      kappa: 1,
      falseAccepts: [],
      trusted: true,
    });
  });

  it('does not trust a judge that passes unfaithful answers', () => {
    const l = labels([
      labeled('q1', false),
      labeled('q2', false),
      labeled('q3', true),
      labeled('q4', true),
    ]);
    const c = calibrate(l, { q1: true, q2: true, q3: true, q4: true });
    expect(c.falseAccepts).toEqual(['q1', 'q2']);
    expect(c.agreement).toBe(0.5);
    expect(c.trusted).toBe(false);
  });

  it('does not trust a judge that skipped labeled answers', () => {
    const c = calibrate(labels([labeled('q1', true), labeled('q2', true)]), {
      q1: true,
    });
    expect(c.missing).toEqual(['q2']);
    expect(c.trusted).toBe(false);
  });
});

describe('labelProblems', () => {
  it('rejects a done case without a label and a todo case with one', () => {
    expect(
      labelProblems(
        labels([labeled('q1', null, 'done'), labeled('q2', true, 'todo')]),
      ),
    ).toEqual(['q1: done without a label', 'q2: labeled but still todo']);
  });

  it('needs an unfaithful label to name the claim', () => {
    expect(labelProblems(labels([labeled('q3', false)]))).toEqual([
      'q3: unfaithful, but names no unsupported claim',
    ]);
  });

  it('accepts the committed labels file, if there is one', () => {
    const path = join(process.cwd(), 'evals/faithfulness/labels.json');
    if (!existsSync(path)) return;
    expect(labelProblems(loadLabels(path))).toEqual([]);
  });
});

describe('judgeVerdicts', () => {
  it('reads pass or fail per answer, for the chosen judge', () => {
    const output = {
      results: {
        results: [
          {
            success: true,
            vars: { id: 'q1' },
            provider: { label: 'judge claude-sonnet-5.5' },
          },
          {
            success: false,
            vars: { id: 'q2' },
            provider: { label: 'judge claude-sonnet-5.5' },
          },
          {
            success: true,
            vars: { id: 'q2' },
            provider: { label: 'judge gpt-5.6-luna' },
          },
        ],
      },
    };
    expect(judgeVerdicts(output, 'sonnet')).toEqual({ q1: true, q2: false });
  });
});

describe('sampleForLabels', () => {
  it('spreads the sample over the styles', () => {
    const cases: FaithfulnessCase[] = ['leiga', 'juridica'].flatMap((style) =>
      Array.from({ length: 10 }, (_, i) => ({
        description: `${style}${i}`,
        vars: {
          id: `${style}${i}`,
          style,
          question: '',
          answer: '',
          sources: [],
        },
      })),
    );
    const sample = sampleForLabels(cases, 4);
    expect(sample.map((c) => c.vars.id)).toEqual([
      'leiga0',
      'leiga5',
      'juridica0',
      'juridica5',
    ]);
  });
});
