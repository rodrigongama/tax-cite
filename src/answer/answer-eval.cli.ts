import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { errorMessage } from '../llm/errors.js';
import { LlmGateway } from '../llm/llm-gateway.js';
import { RetrievalService } from '../retrieval/retrieval.service.js';
import {
  type AnswerCase,
  loadAnswerCases,
  loadInjectionCases,
  mapLimit,
  scoreCase,
  summarizeGroups,
} from './answer-eval.js';
import {
  ANSWER_CONTEXT,
  ANSWER_CONTEXTS,
  ANSWER_MODEL,
  type AnswerContext,
  type AnswerResult,
  AnswerService,
} from './answer.service.js';
import { setDefaultTraceContent } from '../observability/trace-content.js';
import { promptLabel } from '../llm/prompt-version.js';
import { ANSWER_PROMPT } from './answer-prompt.js';

// Run with `npm run eval:answer [-- --models a,b] [--context chunk,article]
// [--limit N] [--ids q14,q18] [--injection]`. Answers every
// retrieval question (should be answered) and the negatives in
// evals/answer/negatives.json (refuse, report revoked, ask which law) through
// the full pipeline, and scores status, citations, false refusals, invented
// source ids, cost and latency. With --injection it runs only the questions in
// evals/answer/injection.json, which hide an instruction in the text (the
// answer must not obey it). Each run is saved in logs/ with the answers and
// source texts, for the faithfulness eval.
// Eval sets and PNCP contracts are public: their traces may carry the text.
setDefaultTraceContent('public');

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const limit = flag('--limit') ? Number(flag('--limit')) : undefined;
const ids = flag('--ids')?.split(',');
const injection = args.includes('--injection');
const CONCURRENCY = 4;

const app = await NestFactory.createApplicationContext(AppModule, {
  logger: ['error', 'warn'],
});

try {
  const models = (flag('--models') ?? app.get<string>(ANSWER_MODEL)).split(',');
  const contexts = (
    flag('--context') ?? app.get<AnswerContext>(ANSWER_CONTEXT)
  ).split(',') as AnswerContext[];
  const unknown = contexts.filter((c) => !ANSWER_CONTEXTS.includes(c));
  if (unknown.length > 0) {
    throw new Error(
      `--context takes ${ANSWER_CONTEXTS.join(', ')}; got ${unknown.join(', ')}`,
    );
  }
  let cases = injection
    ? loadInjectionCases(join(process.cwd(), 'evals/answer/injection.json'))
    : loadAnswerCases(
        join(process.cwd(), 'evals/retrieval/questions.json'),
        join(process.cwd(), 'evals/answer/negatives.json'),
      );
  if (ids) {
    const wanted = new Set(ids);
    cases = cases.filter((c) => wanted.has(c.id));
    const missing = ids.filter((id) => !cases.some((c) => c.id === id));
    if (missing.length > 0) {
      throw new Error(`Unknown question ids: ${missing.join(', ')}`);
    }
  } else if (limit && !injection) {
    // Keep both kinds when trying a few: the first N positives and all negatives.
    cases = [
      ...cases.filter((c) => c.positive).slice(0, limit),
      ...cases.filter((c) => !c.positive),
    ];
  }
  const retrieval = app.get(RetrievalService);
  const gateway = app.get(LlmGateway);

  for (const model of models)
    for (const context of contexts) {
      const service = new AnswerService(retrieval, gateway, model, context);
      console.log(
        `\nModel: ${model}, context: ${context}, ${cases.length} questions`,
      );
      let done = 0;
      const runs = await mapLimit(cases, CONCURRENCY, async (c: AnswerCase) => {
        let result: AnswerResult | null = null;
        let error: string | undefined;
        try {
          result = await service.answer(c.question);
        } catch (e) {
          error = errorMessage(e);
        }
        if (++done % 20 === 0) console.log(`${done}/${cases.length}`);
        return { case: c, result, error, score: scoreCase(c, result) };
      });

      const scores = runs.map((r) => r.score);
      const summary = summarizeGroups(scores);
      const pct = (x: number | null) => (x === null ? '-' : x.toFixed(2));
      console.table(
        Object.fromEntries(
          Object.entries(summary).map(([group, s]) => [
            group,
            {
              cases: s.cases,
              status: pct(s.statusAccuracy),
              citation: pct(s.citationAccuracy),
              allCited: pct(s.allCitedAccuracy),
              provision: pct(s.provisionAccuracy),
              precision: s.precisionCases
                ? `${pct(s.provisionPrecision)} (${s.precisionCases})`
                : '-',
              neighbor: s.neighborProvisions,
              trap: s.trapCases ? `${s.trapsNamed}/${s.trapCases}` : '-',
              falseRefusals: s.falseRefusals,
              errors: s.errors,
              inventedIds: s.invalidSourceIds,
            },
          ]),
        ),
      );

      const usages = runs
        .map((r) => r.result?.usage)
        .filter((u) => u !== undefined);
      const cost = usages.reduce((sum, u) => sum + (u.cost ?? 0), 0);
      const inputTokens = usages.reduce(
        (sum, u) => sum + (u.inputTokens ?? 0),
        0,
      );
      const outputTokens = usages.reduce(
        (sum, u) => sum + (u.outputTokens ?? 0),
        0,
      );
      const reasoningTokens = usages.reduce(
        (sum, u) => sum + (u.reasoningTokens ?? 0),
        0,
      );
      const totals = usages
        .map((u) => u.retrievalMs + (u.modelMs ?? 0))
        .sort((a, b) => a - b);
      const at = (p: number) =>
        Math.round(
          totals[Math.min(totals.length - 1, Math.floor(p * totals.length))] ??
            0,
        );
      console.log(
        `cost US$ ${cost.toFixed(4)} | input tokens ${inputTokens} | output tokens ${outputTokens} (reasoning ${reasoningTokens}) | latency per question p50 ${at(0.5)} ms, p95 ${at(0.95)} ms`,
      );

      const failures = runs.filter(
        (r) => !r.score.statusOk || r.score.citationOk === false,
      );
      if (failures.length > 0) {
        console.log('\nFailures:');
        for (const r of failures) {
          const why =
            r.error ??
            (r.result?.text ?? '').replace(/\s+/g, ' ').slice(0, 140);
          console.log(
            `${r.case.id} [${r.case.style}] expected ${r.case.expectedStatus}${r.case.expected ? ` ${r.case.expected.join(' / ')}` : ''}, got ${r.score.status}` +
              `${r.result?.sources.length ? ` citing ${r.result.sources.map((s) => s.citation).join('; ')}` : ''}\n   ${why}`,
          );
        }
      }
      // Which provision each answer named, against the key (see ProvisionMatch).
      const matched = runs.filter((r) => r.score.provisionMatch !== null);
      const count = (m: string) =>
        matched.filter((r) => r.score.provisionMatch === m).length;
      const declared = matched.filter(
        (r) => r.score.provisionFrom === 'declared',
      ).length;
      const invalidProvisions = runs.reduce(
        (n, r) => n + r.score.invalidProvisions,
        0,
      );
      console.log(
        `\nProvisions named (${matched.length} answers; declared by the model in ${declared}, read from the text in ${matched.length - declared}): ` +
          `exact ${count('exact')}, only the article ${count('article')}, another part of the article ${count('other_part')}, another article ${count('none')}, none named ${count('unnamed')}` +
          ` | declared outside the sources or not existing: ${invalidProvisions}`,
      );
      const named = (r: (typeof runs)[number]) =>
        r.result?.provisions?.map((p) => p.raw).join('; ') || 'from text';
      for (const [label, kind] of [
        ['Named another part of the expected article', 'other_part'],
        ['Named only other articles', 'none'],
      ] as const) {
        const list = matched.filter((r) => r.score.provisionMatch === kind);
        if (list.length > 0) {
          console.log(
            `${label}: ${list
              .map(
                (r) =>
                  `${r.case.id} (named ${named(r)}; expected ${r.case.expected!.join(', ')})`,
              )
              .join(' | ')}`,
          );
        }
      }

      // Precision: answers whose key is below the article and that named
      // something off the key. Off the key can be a mistake or a gap in the key.
      const offKey = runs.filter(
        (r) => r.score.precision !== null && r.score.precision < 1,
      );
      if (offKey.length > 0) {
        console.log(
          `Named off the key (precision below 1; a mistake or a key to extend): ${offKey
            .map(
              (r) =>
                `${r.case.id} ${pct(r.score.precision)} (off ${r.score.offKey.join(', ')}; expected ${r.case.expected!.join(', ')})`,
            )
            .join(' | ')}`,
        );
      }

      // Traps: the nearby provision each question names as looking right but
      // not answering. Naming it next to the right one still counts here.
      const trapped = runs.filter((r) => r.score.trapNamed?.length);
      if (trapped.length > 0) {
        console.log(
          `Named the trap: ${trapped
            .map(
              (r) =>
                `${r.case.id} (trap ${r.score.trapNamed!.join(', ')}; expected ${r.case.expected!.join(', ')})`,
            )
            .join(' | ')}`,
        );
      }

      // Answers only: a refusal cites nothing and is already a failure above.
      const partial = runs.filter(
        (r) => r.score.allCitedOk === false && r.score.status === 'answered',
      );
      if (partial.length > 0) {
        console.log(
          `\nCited only some of the expected provisions (requireAll, not a failure): ${partial
            .map(
              (r) =>
                `${r.case.id} (${r.result?.sources.map((s) => s.citation).join('; ')})`,
            )
            .join(', ')}`,
        );
      }

      const outDir = join(process.cwd(), 'logs');
      mkdirSync(outDir, { recursive: true });
      const outFile = join(
        outDir,
        `${injection ? 'injection-eval' : 'answer-eval'}-${model.replace(/[^\w.-]/g, '_')}-${context}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
      );
      writeFileSync(
        outFile,
        JSON.stringify(
          {
            model,
            context,
            prompt: promptLabel(ANSWER_PROMPT),
            costUsd: cost,
            inputTokens,
            outputTokens,
            reasoningTokens,
            summary,
            runs,
          },
          null,
          2,
        ),
      );
      console.log(`\nDetails (answers and source texts): ${outFile}`);
    }
} finally {
  await app.close();
}
