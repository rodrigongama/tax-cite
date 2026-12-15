// Checks that every file in data/sources.json exists and matches its recorded SHA-256.
// Usage: node scripts/verify-sources.mjs
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';

const dataDir = new URL('../data/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('sources.json', dataDir), 'utf8'));

let failed = 0;
for (const entry of manifest.files) {
  const path = new URL(entry.file, dataDir);
  if (!existsSync(path)) {
    console.error(`MISSING  ${entry.file}`);
    failed++;
    continue;
  }
  const bytes = readFileSync(path);
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (sha !== entry.sha256 || bytes.length !== entry.bytes) {
    console.error(`CHANGED  ${entry.file}`);
    failed++;
  } else {
    console.log(`OK       ${entry.file}`);
  }
}
process.exit(failed === 0 ? 0 : 1);
