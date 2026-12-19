import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { DEFAULT_DATABASE_URL } from '../db/db.module.js';
import { ingestCorpus } from './ingest-norms.js';

// Run with `npm run ingest`. Loads the three official texts in data/raw into
// the database that DATABASE_URL points to (the Docker one by default).
const pool = new Pool({
  connectionString: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
});

try {
  const summary = await ingestCorpus(
    drizzle({ client: pool }),
    join(process.cwd(), 'data'),
  );
  console.table(summary);
} finally {
  await pool.end();
}
