import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import {
  readContractText,
  readManifest,
} from '../contracts/contract-sources.js';
import {
  ContractExtractor,
  DEFAULT_MAX_PART_CHARS,
  type ExtractionResult,
} from './contract-extractor.js';
import { ExtractionModule } from './extraction.module.js';

// Extracts the contract corpus with the model.
//
//   npm run extract -- [c01 c25 ...] [--max-part-chars N] [--out DIR] [--concurrency N]
//
// Reads data/contracts/text/ (run `npm run contracts -- text` first) and writes
// one JSON per contract to logs/extraction/<label>/, plus summary.json. These
// are model outputs: never copy them into the answer key.

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};
const optionValues = new Set(
  ['max-part-chars', 'out', 'concurrency']
    .map((name) => option(name))
    .filter(Boolean),
);
const ids = args.filter((a) => !a.startsWith('--') && !optionValues.has(a));

const maxPartChars = Number(option('max-part-chars') ?? DEFAULT_MAX_PART_CHARS);
const concurrency = Number(option('concurrency') ?? 4);

const manifest = readManifest();
const sources = manifest.contracts.filter(
  (c) => ids.length === 0 || ids.includes(c.id),
);
const unknown = ids.filter((id) => !sources.some((s) => s.id === id));
if (unknown.length > 0) throw new Error(`Unknown ids: ${unknown.join(', ')}`);

const app = await NestFactory.createApplicationContext(ExtractionModule, {
  logger: ['error', 'warn'],
});
const extractor = app.get(ContractExtractor);

const results: (ExtractionResult & { id: string })[] = [];
let out = '';
try {
  const first = sources[0];
  if (!first) throw new Error('No contracts selected');
  const label =
    option('out') ??
    join(
      'logs/extraction',
      maxPartChars === DEFAULT_MAX_PART_CHARS
        ? 'whole'
        : `parts-${maxPartChars}`,
    );
  out = label;
  mkdirSync(out, { recursive: true });

  let next = 0;
  const worker = async () => {
    while (next < sources.length) {
      const source = sources[next++];
      const { pages } = readContractText(source);
      try {
        const result = await extractor.extract(pages, { maxPartChars });
        writeFileSync(
          join(out, `${source.id}.json`),
          `${JSON.stringify({ id: source.id, ...result }, null, 2)}\n`,
        );
        results.push({ id: source.id, ...result });
        const u = result.usage;
        console.log(
          [
            source.id,
            `${result.parts.length} part(s)`,
            `${u.calls} call(s)`,
            result.parts.some((p) => p.repaired) ? 'repaired' : '',
            result.warnings.length
              ? `${result.warnings.length} warning(s)`
              : '',
            `${u.inputTokens} in / ${u.outputTokens} out`,
            `$${u.cost.toFixed(4)}`,
            `${(u.ms / 1000).toFixed(1)} s`,
          ]
            .filter(Boolean)
            .join('  '),
        );
      } catch (error) {
        console.error(`${source.id} failed: ${(error as Error).message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
} finally {
  await app.close();
}

results.sort((a, b) => a.id.localeCompare(b.id));
const total = results.reduce(
  (sum, r) => ({
    cost: sum.cost + r.usage.cost,
    inputTokens: sum.inputTokens + r.usage.inputTokens,
    outputTokens: sum.outputTokens + r.usage.outputTokens,
    calls: sum.calls + r.usage.calls,
  }),
  { cost: 0, inputTokens: 0, outputTokens: 0, calls: 0 },
);
const summary = {
  model: results[0]?.model,
  maxPartChars,
  contracts: results.length,
  failed: sources.length - results.length,
  repaired: results.filter((r) => r.parts.some((p) => p.repaired)).length,
  withWarnings: results
    .filter((r) => r.warnings.length > 0)
    .map((r) => ({ id: r.id, warnings: r.warnings })),
  ...total,
};
writeFileSync(
  join(out, 'summary.json'),
  `${JSON.stringify(summary, null, 2)}\n`,
);
console.log(
  `\n${summary.contracts} extracted, ${summary.failed} failed, ${summary.repaired} repaired, ${summary.withWarnings.length} with warnings; ${total.calls} calls, $${total.cost.toFixed(4)} → ${out}`,
);
