import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { DEFAULT_DATABASE_URL } from '../db/db.module.js';
import {
  SEARCH_METHODS,
  type SearchMethod,
  rerankedOrFallback,
  retrieve,
  retrieveAll,
} from './hybrid-search.js';
import {
  createEmbedderFromEnv,
  createRerankerFromEnv,
} from './retrieval.module.js';

// Run with `npm run search -- "your question" [--k 5] [--method rerank|routed|semantic|keyword|hybrid]`.
const args = process.argv.slice(2);
const take = (flag: string) => {
  const i = args.indexOf(flag);
  if (i === -1) return undefined;
  const [, value] = args.splice(i, 2);
  return value;
};
const k = Number(take('--k') ?? 5);
const method = (take('--method') ?? 'rerank') as SearchMethod;
const query = args.join(' ').trim();

if (
  !query ||
  !Number.isInteger(k) ||
  k < 1 ||
  !SEARCH_METHODS.includes(method)
) {
  console.error(
    'Usage: npm run search -- "your question" [--k 5] [--method rerank|routed|semantic|keyword|hybrid]',
  );
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
});

try {
  const db = drizzle({ client: pool });
  const embedder = createEmbedderFromEnv();
  let hits;
  if (method === 'routed' || method === 'rerank') {
    const all = await retrieveAll(db, embedder, query, {
      k,
      reranker: method === 'rerank' ? createRerankerFromEnv() : undefined,
    });
    for (const c of all.citations) {
      const where = c.resolvedNorm ?? c.candidates?.join(' / ') ?? '?';
      console.log(
        `citation "${c.raw}" -> ${where} ${c.key}: ${c.status}${c.marker ? ` ${c.marker}` : ''}`,
      );
    }
    hits = method === 'rerank' ? rerankedOrFallback(all) : all.routed;
    const t = all.timings;
    console.log(
      `time: embed ${t.embedMs.toFixed(0)} ms, search ${t.searchMs.toFixed(0)} ms` +
        (t.rerankMs === undefined
          ? ''
          : `, rerank ${t.rerankMs.toFixed(0)} ms`) +
        `, total ${t.totalMs.toFixed(0)} ms\n`,
    );
  } else {
    hits = await retrieve(db, embedder, query, method, { k });
  }
  if (hits.length === 0) console.log('No results.');
  for (const [i, hit] of hits.entries()) {
    const body = hit.content.replace(/\s+/g, ' ').slice(0, 220);
    console.log(
      `${i + 1}. ${hit.cited ? 'cited ' : hit.score.toFixed(4)}  ${hit.citation}\n   ${body}\n`,
    );
  }
} finally {
  await pool.end();
}
