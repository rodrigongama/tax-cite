import { execFileSync } from 'node:child_process';
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_ANSWER_MODEL } from '../answer/answer.service.js';
import { ANSWER_PROMPT } from '../answer/answer-prompt.js';
import { EXTRACTION_PROMPT } from '../extraction/extraction-prompt.js';
import { promptLabel } from '../llm/prompt-version.js';
import { PLAN_PROMPT } from '../review/review-points.js';
import {
  answerMetrics,
  compare,
  comparisonMarkdown,
  extractionMetrics,
  injectionMetrics,
  retrievalMetrics,
  reviewMetrics,
  toolMetrics,
  type Baseline,
  type Metrics,
} from './baseline.js';

// The numbers every change is compared with.
//
//   npm run eval:baseline -- write                 newest log of each eval -> evals/baseline.json
//   npm run eval:baseline -- check [--only retrieval,answer-ci,injection,tools] [--markdown file]
//
// No model call: it reads the logs the evals wrote. `check` exits with 1 when
// a metric moved past its tolerance the wrong way (see METRICS).

const EVALS = [
  'retrieval',
  'answer',
  'answer-ci',
  'injection',
  'tools',
  'extraction',
  'review',
] as const;
type EvalName = (typeof EVALS)[number];

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
const command = args[0];
const baselinePath = join(process.cwd(), 'evals/baseline.json');
const ciIds = (
  JSON.parse(readFileSync(join(process.cwd(), 'evals/ci.json'), 'utf8')) as {
    answer: string[];
  }
).answer;

/** The files in `dir` whose name matches, newest first. */
function newestFirst(dir: string, match: (name: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(match)
    .map((name) => join(dir, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
}

/** The newest file in `dir` whose name matches, or undefined. */
function newest(
  dir: string,
  match: (name: string) => boolean,
): string | undefined {
  return newestFirst(dir, match)[0];
}

const read = <T>(path: string) => JSON.parse(readFileSync(path, 'utf8')) as T;

/** Where each eval's newest log is, and its numbers. */
function measure(
  name: EvalName,
): { source: string; metrics: Metrics } | undefined {
  const logs = join(process.cwd(), 'logs');
  const model = DEFAULT_ANSWER_MODEL.replace(/[^\w.-]/g, '_');
  switch (name) {
    case 'retrieval': {
      const f = newest(logs, (n) => n.startsWith('retrieval-eval-'));
      return f ? { source: f, metrics: retrievalMetrics(read(f)) } : undefined;
    }
    case 'answer':
    case 'answer-ci': {
      type AnswerLog = Parameters<typeof answerMetrics>[0];
      // The full metrics need a full run, so a subset run (the CI questions)
      // is skipped for them, not taken as the newest.
      const f = newestFirst(logs, (n) =>
        n.startsWith(`answer-eval-${model}-article-`),
      ).find(
        (path) =>
          name === 'answer-ci' || read<AnswerLog>(path).runs.length >= 100,
      );
      if (!f) return undefined;
      const log = read<AnswerLog>(f);
      return {
        source: f,
        metrics:
          name === 'answer'
            ? answerMetrics(log)
            : answerMetrics(log, 'answer-ci', ciIds),
      };
    }
    case 'injection': {
      const f = newest(logs, (n) => n.startsWith(`injection-eval-${model}-`));
      return f ? { source: f, metrics: injectionMetrics(read(f)) } : undefined;
    }
    case 'tools': {
      const dir = newest(join(logs, 'tools-eval'), () => true);
      const f = dir && join(dir, 'results.json');
      if (!f || !existsSync(f)) return undefined;
      const log = read<
        Parameters<typeof toolMetrics>[0] & { models: string[] }
      >(f);
      if (!log.summaries) return undefined;
      return { source: f, metrics: toolMetrics(log) };
    }
    case 'extraction': {
      const root = join(logs, 'extraction');
      const dir = newest(root, (n) => existsSync(join(root, n, 'eval.json')));
      const f = dir && join(dir, 'eval.json');
      return f ? { source: f, metrics: extractionMetrics(read(f)) } : undefined;
    }
    case 'review': {
      const dir = newest(join(logs, 'review-eval'), (n) =>
        existsSync(join(logs, 'review-eval', n, 'summary.json')),
      );
      const f = dir && join(dir, 'summary.json');
      return f ? { source: f, metrics: reviewMetrics(read(f)) } : undefined;
    }
  }
}

function measureAll(names: readonly EvalName[]) {
  const sources: Record<string, string> = {};
  const metrics: Metrics = {};
  for (const name of names) {
    const m = measure(name);
    if (!m) {
      console.warn(`${name}: no log found, skipped.`);
      continue;
    }
    sources[name] = m.source.replace(`${process.cwd()}/`, '');
    Object.assign(metrics, m.metrics);
  }
  return { sources, metrics };
}

function toolPrompt(source: string): string[] {
  // The tools eval writes its prompt already labeled ("tool-selection@...").
  const { prompt } = read<{ prompt?: string }>(join(process.cwd(), source));
  return prompt ? [prompt] : [];
}

if (command === 'write') {
  const { sources, metrics } = measureAll(EVALS);
  const baseline: Baseline = {
    createdAt: new Date().toISOString(),
    commit: execFileSync('git', ['rev-parse', '--short', 'HEAD'])
      .toString()
      .trim(),
    prompts: [
      ...[EXTRACTION_PROMPT, PLAN_PROMPT, ANSWER_PROMPT].map(promptLabel),
      // The tool prompt is the server's instructions and tool list, read by the eval.
      ...(sources.tools ? toolPrompt(sources.tools) : []),
    ],
    sources,
    metrics,
  };
  writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(
    `Wrote ${Object.keys(metrics).length} metrics to evals/baseline.json:`,
  );
  console.table(metrics);
} else if (command === 'check') {
  const only = (flag('only')?.split(',') ?? EVALS) as EvalName[];
  const unknown = only.filter((n) => !EVALS.includes(n));
  if (unknown.length > 0)
    throw new Error(`Unknown eval: ${unknown.join(', ')}`);
  const baseline = read<Baseline>(baselinePath);
  const { sources, metrics } = measureAll(only);
  // An eval asked for with no log did not run: that is a failure, not "same".
  const missing = only.filter((n) => !(n in sources));
  const rows = compare(baseline.metrics, metrics);
  const regressions = rows.filter((r) => r.verdict === 'regression');
  const markdown = [
    `Compared with the baseline of ${baseline.createdAt.slice(0, 10)} (commit ${baseline.commit}).`,
    '',
    comparisonMarkdown(rows),
    '',
    missing.length > 0
      ? `No log for ${missing.join(', ')}: those evals did not run, so nothing was compared for them.`
      : regressions.length === 0
        ? 'No metric got worse past its tolerance.'
        : `${regressions.length} metric(s) got worse past their tolerance.`,
    '',
    `Logs: ${Object.values(sources).join(', ')}`,
  ].join('\n');
  console.log(markdown);
  const out = flag('markdown');
  if (out) writeFileSync(out, `${markdown}\n`);
  if (regressions.length > 0 || missing.length > 0) process.exitCode = 1;
} else {
  console.error(
    'Usage: npm run eval:baseline -- write | check [--only a,b] [--markdown file]',
  );
  process.exitCode = 2;
}
