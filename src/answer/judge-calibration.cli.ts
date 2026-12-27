import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { latestAnswerLog, loadFaithfulnessCases } from './faithfulness.js';
import {
  TRUST,
  calibrate,
  judgeVerdicts,
  labelProblems,
  loadLabels,
  sampleForLabels,
  type Labels,
} from './judge-calibration.js';

// Calibrating the faithfulness judge against labels written by a person.
//
//   npm run eval:judge -- init [answer-eval log] [--size 30]
//       writes evals/faithfulness/labels.json with a sample of answers, all todo
//   (the person reads each answer and its sources and writes faithful by hand)
//   FAITHFULNESS_CASES=evals/faithfulness/labels.json npm run eval:faithfulness -- --filter-providers sonnet -o logs/judge-labels.json
//   npm run eval:judge -- add logs/answer-eval-<older run>.json [--size 10]
//       appends answers of an older run to label, keeping the labels written
//   npm run eval:judge -- score logs/judge-labels.json [--judge sonnet]
//
// No model call here: `init` copies answers from a log, `score` compares.

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
const positional = args.filter(
  (a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'),
);
const labelsPath = join(process.cwd(), 'evals/faithfulness/labels.json');

if (positional[0] === 'init') {
  if (existsSync(labelsPath)) {
    const current = loadLabels(labelsPath);
    if (current.cases.some((c) => c.status === 'done')) {
      throw new Error(
        'labels.json already has labels; move it away before taking a new sample.',
      );
    }
  }
  const log = positional[1] ?? latestAnswerLog('logs');
  const size = Number(flag('size') ?? 30);
  const sample = sampleForLabels(loadFaithfulnessCases(log), size);
  const labels: Labels = {
    description:
      'Answers to label by hand (evals/faithfulness/README.md): faithful is true when every claim about the law is in the sources the answer cites. Write the label after reading the sources, never from the judge.',
    log: log.replace(`${process.cwd()}/`, ''),
    cases: sample.map((c) => ({
      ...c.vars,
      status: 'todo',
      faithful: null,
      unsupported: [],
      notes: '',
    })),
  };
  writeFileSync(labelsPath, `${JSON.stringify(labels, null, 2)}\n`);
  console.log(
    `Wrote ${labels.cases.length} answers to label to ${labelsPath}.`,
  );
} else if (positional[0] === 'add' && positional[1]) {
  // More answers to label, from another log: older runs, before the current
  // prompt rules, hold more claims without support, which the calibration
  // needs to test the judge's false accepts. Labels already written stay.
  const labels = loadLabels(labelsPath);
  const log = positional[1];
  const size = Number(flag('size') ?? 10);
  const run = basename(log).match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? 'older';
  const taken = new Set(labels.cases.map((c) => c.id));
  const added = sampleForLabels(loadFaithfulnessCases(log), size)
    .map((c) => ({ ...c.vars, id: `${c.vars.id}~${run}` }))
    .filter((c) => !taken.has(c.id))
    .map((c) => ({
      ...c,
      status: 'todo' as const,
      faithful: null,
      unsupported: [],
      notes: `From ${log.replace(`${process.cwd()}/`, '')}.`,
    }));
  labels.cases.push(...added);
  writeFileSync(labelsPath, `${JSON.stringify(labels, null, 2)}\n`);
  console.log(
    `Added ${added.length} answers to label (now ${labels.cases.length}).`,
  );
} else if (positional[0] === 'score' && positional[1]) {
  const labels = loadLabels(labelsPath);
  const problems = labelProblems(labels);
  if (problems.length > 0) throw new Error(problems.join('\n'));
  const output: unknown = JSON.parse(readFileSync(positional[1], 'utf8'));
  const c = calibrate(labels, judgeVerdicts(output, flag('judge')));
  const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
  console.log(`Labeled answers judged: ${c.cases}${c.missing.length ? ` (no verdict: ${c.missing.join(', ')})` : ''}
Agreement: ${pct(c.agreement)}   kappa: ${c.kappa === null ? 'n/a' : c.kappa.toFixed(2)}
Judge passed, person did not: ${c.falseAccepts.join(', ') || 'none'}
Judge failed, person did not: ${c.falseRejects.join(', ') || 'none'}
Trusted (agreement ≥ ${pct(TRUST.minAgreement)}, at most ${TRUST.maxFalseAccepts} false accept): ${c.trusted ? 'yes' : 'no'}`);
  if (!c.trusted) process.exitCode = 1;
} else {
  console.error(
    'Usage: npm run eval:judge -- init [answer-eval log] [--size 30] | add <older answer-eval log> [--size 10] | score <promptfoo output> [--judge label]',
  );
  process.exitCode = 2;
}
