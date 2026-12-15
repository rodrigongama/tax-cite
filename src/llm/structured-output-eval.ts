// Mini-eval: which models return valid structured output?
// Runs the same extraction several times per model and counts valid objects.
//
//   npm run eval:structured                  (3 runs per model)
//   npm run eval:structured -- 5             (5 runs per model)
//   npm run eval:structured -- 3 gemma-4-31b (one model only)
//
// Uses only a SAMPLE contract text. Never put a real client document here.

import {
  buildClauseExtractionPrompt,
  contractClauseSchema,
} from './contract-clause.js';
import { errorMessage } from './errors.js';
import { LlmGateway, logToFile } from './llm-gateway.js';
import { PRICES, createModels } from './models.js';

const SAMPLE_CONTRACT = `
Service agreement between ACME Consultoria Ltda. (CLIENT) and Beta Software S.A. (PROVIDER).
The PROVIDER will develop and maintain a billing system for the CLIENT.
Monthly fee: R$ 12.500,00. Term: from 01/03/2026 to 28/02/2027.
ISS and IRRF are withheld at source by the CLIENT.
`;

const runs = Number(process.argv[2] ?? 3);
const only = process.argv[3];

const models = createModels();
const gateway = new LlmGateway(models, {
  prices: PRICES,
  recordCall: logToFile(),
});
const ids = gateway.listModels().filter((id) => !only || id === only);

if (ids.length === 0) {
  console.error('No model matches. Available:', gateway.listModels());
  process.exit(1);
}

const prompt = buildClauseExtractionPrompt(SAMPLE_CONTRACT);

for (const id of ids) {
  let valid = 0;
  let firstTry = 0;
  let totalMs = 0;
  const failures: string[] = [];

  for (let i = 0; i < runs; i++) {
    const startedAt = Date.now();
    try {
      const result = await gateway.generateStructured(
        id,
        prompt,
        contractClauseSchema,
      );
      valid++;
      if (result.attempts === 1) firstTry++;
    } catch (error) {
      failures.push(errorMessage(error));
    }
    totalMs += Date.now() - startedAt;
  }

  console.log(
    `${id}: ${valid}/${runs} valid, ${firstTry}/${runs} on the first try, ` +
      `avg ${Math.round(totalMs / runs)} ms`,
  );
  for (const failure of new Set(failures)) console.log(`  failure: ${failure}`);
}
