import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { DEFAULT_ANSWER_MODEL } from '../answer/answer.service.js';
import { errorMessage } from '../llm/errors.js';
import { LlmGateway, type ToolDefinition } from '../llm/llm-gateway.js';
import { LlmModule } from '../llm/llm.module.js';
import { mapLimit } from '../answer/answer-eval.js';
import { promptLabel, promptVersion } from '../llm/prompt-version.js';
import { setDefaultTraceContent } from '../observability/trace-content.js';
import { connectTaxCite } from './mcp-client.js';
import { MCP_SERVER_INSTRUCTIONS } from './mcp-options.js';
import {
  loadToolCases,
  scoreToolCase,
  summarizeToolScores,
  type ToolCaseScore,
} from './tool-eval.js';

// Tool selection eval.
//
//   npm run eval:tools -- [--models deepseek-v4-flash,claude-sonnet-5.5] [--runs 3] [--url http://localhost:3000/mcp] [--ids t01,t05]
//
// Lists the tools from a running MCP server (start the API first, or pass
// --url), as a client without a key sees them, and asks each model for its
// first step on every `done` case of evals/tools/cases.json. No tool runs.
// Writes logs/tools-eval/<timestamp>/results.json.

// The eval cases are written for the eval: their text may be traced in full.
setDefaultTraceContent('public');

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};
const models = (flag('models') ?? DEFAULT_ANSWER_MODEL).split(',');
const runs = Number(flag('runs') ?? 1);
const url =
  flag('url') ?? process.env.TAXCITE_MCP_URL ?? 'http://localhost:3000/mcp';
const ids = flag('ids')?.split(',');
const CONCURRENCY = 4;

const all = loadToolCases(join(process.cwd(), 'evals/tools/cases.json'));
const cases = all.filter(
  (c) => c.status === 'done' && (!ids || ids.includes(c.id)),
);
if (cases.length === 0) {
  console.error(
    `No case to score: ${all.filter((c) => c.status === 'todo').length} of ${all.length} are still todo (see evals/tools/README.md).`,
  );
  process.exit(1);
}

const connection = await connectTaxCite({
  url,
  clientName: 'taxcite-tool-eval',
});
// The definitions as the server lists them, without execute: nothing runs.
const tools = Object.fromEntries(
  Object.entries(connection.tools).map(
    ([name, t]): [string, ToolDefinition] => [
      name,
      { description: t.description, inputSchema: t.inputSchema },
    ],
  ),
);
await connection.close();

// What the model chooses from: the server's instructions and every tool as listed.
const prompt = promptVersion(
  'tool-selection',
  MCP_SERVER_INSTRUCTIONS,
  Object.entries(connection.tools).map(([name, t]) => ({
    name,
    description: t.description,
    inputSchema: t.inputSchema,
  })),
);

const app = await NestFactory.createApplicationContext(LlmModule, {
  logger: ['error', 'warn'],
});
const gateway = app.get(LlmGateway);
const results: Record<string, unknown>[] = [];
const summaries: Record<string, unknown>[] = [];

try {
  console.log(
    `${cases.length} case(s), ${Object.keys(tools).length} tools from ${url} (${promptLabel(prompt)}), ${runs} run(s) per model.\n`,
  );
  for (const model of models) {
    for (let run = 1; run <= runs; run++) {
      let cost = 0;
      const scores = await mapLimit(cases, CONCURRENCY, async (c) => {
        try {
          const r = await gateway.generateWithTools(model, c.prompt, tools, {
            system: MCP_SERVER_INSTRUCTIONS,
            prompt,
          });
          cost += r.record.cost ?? 0;
          const score = scoreToolCase(c.expected!, r.toolCalls, c.id);
          results.push({
            model,
            run,
            ...score,
            input: r.toolCalls[0]?.input,
            text: r.text,
          });
          return score;
        } catch (error) {
          const score: ToolCaseScore = {
            id: c.id,
            rightTool: false,
            rightArgs: c.expected!.tool === null ? null : false,
            extraCalls: 0,
            called: [],
          };
          results.push({ model, run, ...score, error: errorMessage(error) });
          return score;
        }
      });
      const s = summarizeToolScores(scores);
      summaries.push({ model, run, ...s, costUsd: cost });
      const pct = (x: number | null) =>
        x === null ? 'n/a' : `${(x * 100).toFixed(0)}%`;
      console.log(
        `${model} run ${run}: right tool ${pct(s.rightTool)}, right args ${pct(s.rightArgs)}, no tool when none needed ${pct(s.noToolRight)} of ${s.noToolCases}, extra calls ${s.extraCalls}, US$ ${cost.toFixed(4)}`,
      );
      for (const miss of scores.filter(
        (x) => !x.rightTool || x.rightArgs === false,
      )) {
        console.log(
          `  ${miss.id}: called ${miss.called.join(', ') || 'nothing'}`,
        );
      }
    }
  }
  const dir = join(
    process.cwd(),
    'logs/tools-eval',
    new Date().toISOString().replace(/[:.]/g, '-'),
  );
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'results.json'),
    JSON.stringify(
      { url, prompt: promptLabel(prompt), models, runs, summaries, results },
      null,
      2,
    ),
  );
  console.log(`\nSaved ${join(dir, 'results.json')}`);
} finally {
  await app.close();
}
