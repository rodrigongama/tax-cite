import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { DEFAULT_DATABASE_URL } from '../db/db.module.js';
import { embedChunks } from './embed-chunks.js';
import { createOpenRouterEmbedder } from './embedder.js';

// Run with `npm run embed` (all chunks) or `npm run embed -- --limit 20` (a cheap trial).
// Sends the chunk texts, which are public legislation, to OpenRouter with
// OPENROUTER_API_KEY. Safe to run again: it only fills chunks still empty.
const apiKey = process.env.OPENROUTER_API_KEY;
if (!apiKey) {
  console.error(
    'OPENROUTER_API_KEY is not set. Put it in .env (see .env.example).',
  );
  process.exit(1);
}

const limitArg = process.argv.indexOf('--limit');
const limit = limitArg === -1 ? undefined : Number(process.argv[limitArg + 1]);
if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) {
  console.error('--limit needs a positive whole number, e.g. --limit 20');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
});

try {
  const summary = await embedChunks(
    drizzle({ client: pool }),
    createOpenRouterEmbedder({ apiKey }),
    {
      limit,
      onBatch: (done, remaining) =>
        console.log(`embedded ${done}, ${remaining} left`),
    },
  );
  console.table([summary]);
} finally {
  await pool.end();
}
