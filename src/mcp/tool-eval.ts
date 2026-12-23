import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { ToolCallResult } from '../llm/llm-gateway.js';
import { TOOL_NAMES, toolInputs } from '../tools/tool-definitions.js';

/**
 * Tool selection eval: given a user's request and the tools as the MCP server
 * lists them, does the model call the right tool with the right arguments,
 * and nothing it does not need? Only the model's first step is scored; no
 * tool runs.
 */

const toolName = z.enum(TOOL_NAMES);

const expectedSchema = z.object({
  /** The tool to call first; null when no tool should be called. */
  tool: toolName.nullable(),
  /** Other tools that are also right as the first call. */
  acceptable: z.array(toolName).default([]),
  /**
   * Arguments the call must carry: each value must appear in the model's
   * argument, ignoring case, accents and punctuation ("art. 173" matches
   * "Art 173 do CTN").
   */
  args: z.record(z.string(), z.string()).default({}),
});

export const toolCaseSchema = z.object({
  id: z.string().regex(/^t\d{2}$/),
  /** The user's message, as a client would send it. */
  prompt: z.string().min(3),
  /** What the case tests and the trap nearby. */
  notes: z.string().default(''),
  status: z.enum(['todo', 'done']),
  /** Written by hand; null while the case is todo. */
  expected: expectedSchema.nullable(),
});
export type ToolCase = z.infer<typeof toolCaseSchema>;
export type ExpectedCall = z.infer<typeof expectedSchema>;

export const toolCasesFileSchema = z.object({
  cases: z.array(toolCaseSchema),
});

/** Reads and checks the cases file: a done case has an expected call whose arguments the tool takes. */
export function loadToolCases(path: string): ToolCase[] {
  const { cases } = toolCasesFileSchema.parse(
    JSON.parse(readFileSync(path, 'utf8')),
  );
  const problems = toolCaseProblems(cases);
  if (problems.length > 0) {
    throw new Error(`Invalid tool cases:\n${problems.join('\n')}`);
  }
  return cases;
}

export function toolCaseProblems(cases: ToolCase[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const c of cases) {
    if (seen.has(c.id)) problems.push(`${c.id}: duplicate id`);
    seen.add(c.id);
    if (c.status === 'done' && !c.expected) {
      problems.push(`${c.id}: a done case needs expected`);
    }
    const e = c.expected;
    if (!e) continue;
    if (e.tool === null && Object.keys(e.args).length > 0) {
      problems.push(`${c.id}: args given with no tool`);
    }
    if (e.tool && e.acceptable.includes(e.tool)) {
      problems.push(`${c.id}: ${e.tool} is both the tool and acceptable`);
    }
    if (e.tool) {
      const shape = toolInputs[e.tool].shape as Record<string, unknown>;
      for (const arg of Object.keys(e.args)) {
        if (!(arg in shape)) {
          problems.push(`${c.id}: ${e.tool} has no argument "${arg}"`);
        }
      }
    }
  }
  return problems;
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9§]+/g, ' ')
    .trim();

/**
 * Whether the model's argument holds the expected value (see `args`). Also
 * compared without spaces, so a value written with punctuation matches one
 * sent without it: "21.154.554/0001-13" and "21154554000113".
 */
export function argMatches(actual: unknown, expected: string): boolean {
  if (actual === undefined || actual === null) return false;
  const text = fold(
    typeof actual === 'string' ? actual : JSON.stringify(actual),
  );
  const want = fold(expected);
  const tight = (s: string) => s.replace(/ /g, '');
  return text.includes(want) || tight(text).includes(tight(want));
}

export interface ToolCaseScore {
  id: string;
  /** The first call is the expected tool or an acceptable one; for no tool, no call. */
  rightTool: boolean;
  /** Right tool and every expected argument present (an acceptable other tool counts); null when no tool is expected. */
  rightArgs: boolean | null;
  /** Calls beyond the first, or any call when none was expected. */
  extraCalls: number;
  called: string[];
}

export function scoreToolCase(
  expected: ExpectedCall,
  calls: ToolCallResult[],
  id: string,
): ToolCaseScore {
  const called = calls.map((c) => c.name);
  const first = calls[0];
  if (expected.tool === null) {
    return {
      id,
      rightTool: calls.length === 0,
      rightArgs: null,
      extraCalls: calls.length,
      called,
    };
  }
  const rightTool =
    !!first &&
    (first.name === expected.tool ||
      expected.acceptable.includes(first.name as never));
  // The expected arguments are for the expected tool; an acceptable other tool passes on its own.
  const input = (first?.input ?? {}) as Record<string, unknown>;
  const rightArgs =
    rightTool &&
    (first.name !== expected.tool ||
      Object.entries(expected.args).every(([k, v]) => argMatches(input[k], v)));
  return {
    id,
    rightTool,
    rightArgs,
    extraCalls: Math.max(0, calls.length - 1),
    called,
  };
}

export interface ToolEvalSummary {
  cases: number;
  rightTool: number | null;
  /** Over the cases that expect a tool; null when there are none. */
  rightArgs: number | null;
  /** Over the cases that expect no tool (the model answered or asked without calling one); null when there are none. */
  noToolRight: number | null;
  noToolCases: number;
  extraCalls: number;
}

export function summarizeToolScores(scores: ToolCaseScore[]): ToolEvalSummary {
  const withTool = scores.filter((s) => s.rightArgs !== null);
  const noTool = scores.filter((s) => s.rightArgs === null);
  const share = (n: number, d: number) => (d === 0 ? null : n / d);
  return {
    cases: scores.length,
    rightTool: share(scores.filter((s) => s.rightTool).length, scores.length),
    rightArgs: share(
      withTool.filter((s) => s.rightArgs).length,
      withTool.length,
    ),
    noToolRight: share(noTool.filter((s) => s.rightTool).length, noTool.length),
    noToolCases: noTool.length,
    extraCalls: scores.reduce((n, s) => n + s.extraCalls, 0),
  };
}
