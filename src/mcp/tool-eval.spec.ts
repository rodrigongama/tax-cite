import { describe, expect, it } from 'vitest';
import {
  argMatches,
  type ExpectedCall,
  loadToolCases,
  scoreToolCase,
  summarizeToolScores,
  toolCaseProblems,
  type ToolCase,
} from './tool-eval.js';

const expected = (e: Partial<ExpectedCall>): ExpectedCall => ({
  tool: null,
  acceptable: [],
  args: {},
  ...e,
});
const call = (name: string, input: Record<string, unknown> = {}) => ({
  name,
  input,
});

describe('tool cases file', () => {
  it('parses and has no problems', () => {
    const cases = loadToolCases('evals/tools/cases.json');
    expect(cases.length).toBeGreaterThanOrEqual(24);
  });

  it('finds the mistakes a hand-written case can have', () => {
    const base: ToolCase = {
      id: 't01',
      prompt: 'x',
      notes: '',
      status: 'done',
      expected: null,
    };
    expect(
      toolCaseProblems([
        base,
        { ...base, id: 't02', expected: expected({ args: { query: 'x' } }) },
        {
          ...base,
          id: 't03',
          expected: expected({ tool: 'lookup_citation', args: { query: 'x' } }),
        },
        {
          ...base,
          id: 't03',
          expected: expected({
            tool: 'lookup_cnpj',
            acceptable: ['lookup_cnpj'],
          }),
        },
      ]),
    ).toEqual([
      't01: a done case needs expected',
      't02: args given with no tool',
      't03: lookup_citation has no argument "query"',
      't03: duplicate id',
      't03: lookup_cnpj is both the tool and acceptable',
    ]);
  });
});

describe('argMatches', () => {
  it('ignores case, accents and punctuation', () => {
    expect(argMatches('Art 173 do CTN', 'art. 173')).toBe(true);
    expect(argMatches('decadência', 'DECADENCIA')).toBe(true);
    expect(argMatches(undefined, 'x')).toBe(false);
  });

  it('matches a value with or without punctuation', () => {
    expect(argMatches('21154554000113', '21.154.554/0001-13')).toBe(true);
    expect(argMatches('21.154.554/0001-13', '21154554000113')).toBe(true);
    expect(argMatches('12ABC34501DE35', '12.ABC.345/01DE-35')).toBe(true);
    expect(argMatches('art. 11, § 9º, da LC 214/2025', 'art. 11, § 9')).toBe(
      true,
    );
    expect(argMatches('art. 11, § 1º, da LC 214/2025', 'art. 11, § 9')).toBe(
      false,
    );
    expect(argMatches('15579196000198', '21.154.554/0001-13')).toBe(false);
  });
});

describe('scoreToolCase', () => {
  it('scores the right tool with the right arguments', () => {
    const score = scoreToolCase(
      expected({ tool: 'lookup_citation', args: { citation: 'art. 173' } }),
      [call('lookup_citation', { citation: 'art. 173 do CTN' })],
      't05',
    );
    expect(score).toMatchObject({
      rightTool: true,
      rightArgs: true,
      extraCalls: 0,
    });
  });

  it('scores the right tool with a wrong argument', () => {
    const score = scoreToolCase(
      expected({ tool: 'lookup_citation', args: { citation: 'art. 173' } }),
      [call('lookup_citation', { citation: 'art. 174 do CTN' })],
      't05',
    );
    expect(score).toMatchObject({ rightTool: true, rightArgs: false });
  });

  it('accepts an acceptable tool and counts the calls after the first', () => {
    const score = scoreToolCase(
      expected({
        tool: 'lookup_citation',
        acceptable: ['search_legislation'],
        args: { citation: 'art. 5' },
      }),
      [
        call('search_legislation', { query: 'art. 5' }),
        call('lookup_citation'),
      ],
      't08',
    );
    expect(score).toMatchObject({
      rightTool: true,
      rightArgs: true,
      extraCalls: 1,
    });
  });

  it('wants no call when no tool is expected', () => {
    expect(scoreToolCase(expected({}), [], 't21')).toMatchObject({
      rightTool: true,
      rightArgs: null,
      extraCalls: 0,
    });
    expect(
      scoreToolCase(expected({}), [call('search_legislation')], 't21'),
    ).toMatchObject({ rightTool: false, extraCalls: 1 });
  });

  it('summarizes the shares', () => {
    const summary = summarizeToolScores([
      { id: 'a', rightTool: true, rightArgs: true, extraCalls: 0, called: [] },
      { id: 'b', rightTool: true, rightArgs: false, extraCalls: 1, called: [] },
      { id: 'c', rightTool: false, rightArgs: null, extraCalls: 1, called: [] },
      { id: 'd', rightTool: true, rightArgs: null, extraCalls: 0, called: [] },
    ]);
    expect(summary).toEqual({
      cases: 4,
      rightTool: 0.75,
      rightArgs: 0.5,
      noToolRight: 0.5,
      noToolCases: 2,
      extraCalls: 2,
    });
  });

  it('gives no rate for a kind of case the run did not have', () => {
    const summary = summarizeToolScores([
      { id: 'a', rightTool: true, rightArgs: null, extraCalls: 0, called: [] },
    ]);
    expect(summary.rightArgs).toBeNull();
    expect(summary.noToolRight).toBe(1);
    expect(summarizeToolScores([]).rightTool).toBeNull();
  });
});
