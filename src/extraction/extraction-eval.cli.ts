import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readAnswerKey } from './answer-key.js';
import { contractExtractionSchema } from './contract-schema.js';
import { costReport, type ExtractionUsage } from './extraction-cost.js';
import {
  type CaseScore,
  type ExtractionEvalReport,
  LIST_FIELDS,
  SCALAR_FIELDS,
  scoreCase,
  summarize,
} from './extraction-eval.js';

// Scores extraction runs against the answer key, field by field, and reports
// what each run cost per contract.
//
//   npm run eval:extraction -- [logs/extraction/whole ...] [--diff]
//
// Each directory is the output of `npm run extract` (one JSON per contract).
// With several directories, they are compared on the cases all of them have.
// Writes eval.json (the report and every difference) into each directory;
// --diff also prints the differences of the first one, tax clauses aside.
// Makes no model call: run `npm run extract` first.

const args = process.argv.slice(2);
const showDiff = args.includes('--diff');
const dirs = args.filter((a) => !a.startsWith('--'));
if (dirs.length === 0) dirs.push('logs/extraction/whole');

const done = readAnswerKey().cases.filter((c) => c.status === 'done');
if (done.length === 0) throw new Error('No case of the answer key is done');

for (const dir of dirs) {
  if (!existsSync(dir)) throw new Error(`No such run: ${dir}`);
}
const outputPath = (dir: string, id: string) => join(dir, `${id}.json`);
const cases = done.filter((c) =>
  dirs.every((dir) => existsSync(outputPath(dir, c.id))),
);
const skipped = done.filter((c) => !cases.includes(c)).map((c) => c.id);
if (cases.length === 0) throw new Error('No case has an output in every run');

const runs = dirs.map((dir) => {
  const usages: ExtractionUsage[] = [];
  const scores: CaseScore[] = cases.map((c) => {
    const output = JSON.parse(readFileSync(outputPath(dir, c.id), 'utf8')) as {
      data: unknown;
      usage: ExtractionUsage;
    };
    usages.push(output.usage);
    const got = contractExtractionSchema.parse(output.data);
    return scoreCase(c.id, c.expected, got);
  });
  const report = summarize(scores);
  const cost = costReport(usages);
  writeFileSync(
    join(dir, 'eval.json'),
    `${JSON.stringify({ report, cost, scores }, null, 2)}\n`,
  );
  return { dir, report, cost, scores };
});

const pct = (x: number) => `${Math.round(100 * x)}%`;
const scalarCell = (
  r: ExtractionEvalReport,
  f: (typeof SCALAR_FIELDS)[number],
) => {
  const m = r.scalars[f];
  return `${m.correct}/${m.cases} ${pct(m.accuracy)} (missed ${m.missed}, invented ${m.invented})`;
};
const listCell = (r: ExtractionEvalReport, f: (typeof LIST_FIELDS)[number]) => {
  const m = r.lists[f];
  return `P ${pct(m.precision)} R ${pct(m.recall)} F1 ${pct(m.f1)}, exact ${m.exact}/${m.cases}`;
};
const table = Object.fromEntries([
  ...SCALAR_FIELDS.map((f) => [
    f,
    Object.fromEntries(
      runs.map(({ dir, report }) => [dir, scalarCell(report, f)]),
    ),
  ]),
  ...LIST_FIELDS.map((f) => [
    f,
    Object.fromEntries(
      runs.map(({ dir, report }) => [dir, listCell(report, f)]),
    ),
  ]),
]);

console.log(
  `${cases.length} cases of the answer key${skipped.length > 0 ? `; no output in every run for ${skipped.join(', ')}` : ''}`,
);
console.table(table);

const usd = (x: number) => `US$ ${x.toFixed(4)}`;
console.log('\nPer contract (model only; OCR runs locally and costs nothing):');
console.table(
  Object.fromEntries(
    runs.map(({ dir, cost: c }) => [
      dir,
      {
        cost: `${usd(c.cost.median)} median, ${usd(c.cost.min)} to ${usd(c.cost.max)}`,
        seconds: `${Math.round(c.seconds.median)} median, ${Math.round(c.seconds.max)} max`,
        tokens: `${Math.round(c.inputTokens.median)} in, ${Math.round(c.outputTokens.median)} out`,
        reasoning: `${Math.round(100 * c.reasoningShare)}% of output`,
        '1,000 contracts': `US$ ${c.per1000.toFixed(2)}`,
      },
    ]),
  ),
);

if (showDiff) {
  const { dir, scores } = runs[0];
  console.log(`\nDifferences in ${dir} (tax clauses in eval.json):`);
  for (const s of scores) {
    for (const f of SCALAR_FIELDS) {
      const r = s.scalars[f];
      if (!r.ok) {
        console.log(
          `${s.id} ${f}: key ${JSON.stringify(r.expected)}, got ${JSON.stringify(r.got)}`,
        );
      }
    }
    for (const f of LIST_FIELDS) {
      const r = s.lists[f];
      if (
        f === 'taxClauses' ||
        (r.extra.length === 0 && r.missing.length === 0)
      ) {
        continue;
      }
      console.log(
        `${s.id} ${f}: missing ${JSON.stringify(r.missing)}, extra ${JSON.stringify(r.extra)}`,
      );
    }
  }
}
