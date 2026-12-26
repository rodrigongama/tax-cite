import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { FaithfulnessCase } from './faithfulness.js';

/**
 * The faithfulness judge is a model, so its score is trusted only once it
 * agrees with a person. `evals/faithfulness/labels.json` holds a sample of
 * answers, each with the sources it cites; the person reads each one and
 * writes `faithful` by hand (true when every claim about the law is in the
 * sources). The judge then reads the same answers, and its verdicts are
 * compared with the labels.
 */
export const labeledCaseSchema = z.object({
  id: z.string(),
  style: z.string(),
  question: z.string(),
  answer: z.string(),
  sources: z.array(
    z.object({ id: z.string(), citation: z.string(), content: z.string() }),
  ),
  status: z.enum(['todo', 'done']),
  /** Written by the person: every claim backed by the sources. */
  faithful: z.boolean().nullable(),
  /** The claims the person found without support, when not faithful. */
  unsupported: z.array(z.string()).default([]),
  notes: z.string().default(''),
});
export type LabeledCase = z.infer<typeof labeledCaseSchema>;

export const labelsSchema = z.object({
  description: z.string(),
  /** The answer-eval log the sample was taken from. */
  log: z.string(),
  cases: z.array(labeledCaseSchema),
});
export type Labels = z.infer<typeof labelsSchema>;

export function loadLabels(path: string): Labels {
  return labelsSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

export function labelProblems(labels: Labels): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const c of labels.cases) {
    if (seen.has(c.id)) problems.push(`${c.id}: listed twice`);
    seen.add(c.id);
    if (c.status === 'done' && c.faithful === null) {
      problems.push(`${c.id}: done without a label`);
    }
    if (c.status === 'todo' && c.faithful !== null) {
      problems.push(`${c.id}: labeled but still todo`);
    }
    if (c.faithful === true && c.unsupported.length > 0) {
      problems.push(`${c.id}: faithful, yet lists unsupported claims`);
    }
    if (c.faithful === false && c.unsupported.length === 0) {
      problems.push(`${c.id}: unfaithful, but names no unsupported claim`);
    }
  }
  return problems;
}

/** The labeled answers as judge cases, for promptfoo. */
export function labeledJudgeCases(labels: Labels): FaithfulnessCase[] {
  return labels.cases.map((c) => ({
    description: c.id,
    vars: {
      id: c.id,
      style: c.style,
      question: c.question,
      answer: c.answer,
      sources: c.sources,
    },
  }));
}

/** The judge is trusted when it agrees this much and lets this few through. */
export const TRUST = { minAgreement: 0.9, maxFalseAccepts: 1 } as const;

export type Calibration = {
  cases: number;
  agreement: number;
  /** Agreement beyond chance (Cohen's kappa); null when it is undefined. */
  kappa: number | null;
  /** The judge passed an answer the person found unfaithful: the costly error. */
  falseAccepts: string[];
  /** The judge failed an answer the person found faithful. */
  falseRejects: string[];
  /** Labeled answers the judge has no verdict for. */
  missing: string[];
  trusted: boolean;
};

/** Compares the judge's verdicts (`id` → passed) with the person's labels. */
export function calibrate(
  labels: Labels,
  verdicts: Record<string, boolean>,
): Calibration {
  const done = labels.cases.filter((c) => c.status === 'done');
  const missing = done.filter((c) => !(c.id in verdicts)).map((c) => c.id);
  const pairs = done
    .filter((c) => c.id in verdicts)
    .map((c) => ({ id: c.id, human: c.faithful!, judge: verdicts[c.id] }));
  const n = pairs.length;
  const agree = pairs.filter((p) => p.human === p.judge).length;
  const agreement = n === 0 ? 0 : agree / n;
  const humanYes = pairs.filter((p) => p.human).length / (n || 1);
  const judgeYes = pairs.filter((p) => p.judge).length / (n || 1);
  const chance = humanYes * judgeYes + (1 - humanYes) * (1 - judgeYes);
  const kappa =
    n === 0 || chance === 1 ? null : (agreement - chance) / (1 - chance);
  const falseAccepts = pairs
    .filter((p) => p.judge && !p.human)
    .map((p) => p.id);
  const falseRejects = pairs
    .filter((p) => !p.judge && p.human)
    .map((p) => p.id);
  return {
    cases: n,
    agreement,
    kappa,
    falseAccepts,
    falseRejects,
    missing,
    trusted:
      n > 0 &&
      missing.length === 0 &&
      agreement >= TRUST.minAgreement &&
      falseAccepts.length <= TRUST.maxFalseAccepts,
  };
}

/**
 * The judge's verdict per answer from a promptfoo output file
 * (`promptfoo eval -o file.json`), for one judge when the run had several.
 */
export function judgeVerdicts(
  output: unknown,
  judgeLabel?: string,
): Record<string, boolean> {
  type Row = {
    success?: boolean;
    vars?: { id?: string };
    testCase?: { vars?: { id?: string } };
    provider?: { label?: string; id?: string };
  };
  const rows =
    (output as { results?: { results?: Row[] } }).results?.results ?? [];
  const verdicts: Record<string, boolean> = {};
  for (const row of rows) {
    const label = row.provider?.label ?? row.provider?.id ?? '';
    if (judgeLabel && !label.includes(judgeLabel)) continue;
    const id = row.vars?.id ?? row.testCase?.vars?.id;
    if (id) verdicts[id] = row.success === true;
  }
  return verdicts;
}

/**
 * Picks the sample to label: answered questions with sources, spread over the
 * styles (every `step`-th of each), at most `size`.
 */
export function sampleForLabels(
  cases: FaithfulnessCase[],
  size: number,
): FaithfulnessCase[] {
  const byStyle = new Map<string, FaithfulnessCase[]>();
  for (const c of cases) {
    const list = byStyle.get(c.vars.style) ?? [];
    list.push(c);
    byStyle.set(c.vars.style, list);
  }
  const perStyle = Math.ceil(size / Math.max(1, byStyle.size));
  return [...byStyle.values()]
    .flatMap((list) => {
      const step = Math.max(1, Math.floor(list.length / perStyle));
      return list.filter((_, i) => i % step === 0).slice(0, perStyle);
    })
    .slice(0, size);
}
