import { and, asc, eq, like, or } from 'drizzle-orm';
import type { PgAsyncDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { norm, provision, provisionVersion } from '../db/schema.js';
import { provisionLine } from '../ingestion/chunking.js';
import { articleKey, isWithin } from './provision-keys.js';
import type { SearchHit } from './search-methods.js';

type AnyDatabase = PgAsyncDatabase<PgQueryResultHKT>;

export interface ExpansionOptions {
  /**
   * An article whose text in force fits in this many characters is given
   * whole. All but one of the corpus's 1,000 articles fit in 10,000 (next
   * longest: LC 227 art. 2, 9,111; LC 214 art. 26, 8,649). With 6,000, nine
   * went in part, and the model refused or answered from the wrong part when
   * the item it needed was left out (LC 214 art. 11, X; art. 26, IV). The
   * longer one (LC 227 art. 113, 13,242) is given in part: the caput plus
   * every paragraph or item a hit came from, with all of its sub-items.
   */
  maxArticleChars?: number;
  /** Articles to return, in order of their best hit. */
  maxSources?: number;
}

export const DEFAULT_MAX_ARTICLE_CHARS = 10_000;

/** Marks text left out of an article given in part. */
export const OMITTED = '[…]';

/**
 * The top-level part of an article a key belongs to: "art26-IV-a" → "art26-IV",
 * "art11§9-III" → "art11§9", "art26§5-A-I" → "art26§5-A" (a lettered
 * paragraph), the caput "art26" → "art26".
 */
export function branchKey(key: string): string {
  const article = articleKey(key);
  const rest = key.slice(article.length);
  const paragraph = /^§(?:u|\d+)(?:-([A-Z])(?=-|$))?/.exec(rest);
  if (paragraph) {
    const [whole, letter] = paragraph;
    // "§5-A" is paragraph 5-A; "§5-I" is item I of paragraph 5.
    return (
      article +
      (letter && /^[IVXLC]$/.test(letter) ? whole.slice(0, -2) : whole)
    );
  }
  const item = /^-[^-§]+/.exec(rest);
  return item ? article + item[0] : article;
}

interface ArticleRow {
  norm: string;
  key: string;
  kind: (typeof provision.$inferSelect)['kind'];
  label: string;
  citation: string;
  text: string | null;
}

async function loadArticles(
  db: AnyDatabase,
  articles: { norm: string; article: string }[],
): Promise<ArticleRow[]> {
  if (articles.length === 0) return [];
  return db
    .select({
      norm: norm.shortName,
      key: provision.key,
      kind: provision.kind,
      label: provision.label,
      citation: provision.citation,
      text: provisionVersion.text,
    })
    .from(provision)
    .innerJoin(norm, eq(norm.id, provision.normId))
    .leftJoin(
      provisionVersion,
      and(
        eq(provisionVersion.provisionId, provision.id),
        eq(provisionVersion.status, 'vigente'),
      ),
    )
    .where(
      or(
        ...articles.map(({ norm: n, article }) =>
          and(
            eq(norm.shortName, n),
            or(
              eq(provision.key, article),
              like(provision.key, `${article}§%`),
              like(provision.key, `${article}-%`),
            ),
          ),
        ),
      ),
    )
    .orderBy(asc(norm.shortName), asc(provision.position));
}

/**
 * Turns retrieved chunks into whole articles ("small to big"): the search
 * still matches small chunks, but the model reads the article each chunk came
 * from, so a list split across chunks, or a paragraph that needs its caput,
 * arrives complete. Chunks of the same article become one source, at the rank
 * of its best chunk. Sources that are not chunks (negative `chunkId`, such as
 * a revoked provision's status) pass through unchanged.
 */
export async function expandToArticles(
  db: AnyDatabase,
  hits: SearchHit[],
  options: ExpansionOptions = {},
): Promise<SearchHit[]> {
  const maxChars = options.maxArticleChars ?? DEFAULT_MAX_ARTICLE_CHARS;
  const maxSources = options.maxSources ?? Number.POSITIVE_INFINITY;

  // Group hits by article, in order of the best hit of each.
  const groups = new Map<
    string,
    { norm: string; article: string; hits: SearchHit[] }
  >();
  const order: (string | SearchHit)[] = [];
  for (const h of hits) {
    if (h.chunkId < 0) {
      order.push(h);
      continue;
    }
    const article = articleKey(h.provisionKey.replace(/~\d+$/, ''));
    const id = `${h.norm}:${article}`;
    const group = groups.get(id);
    if (group) group.hits.push(h);
    else {
      groups.set(id, { norm: h.norm, article, hits: [h] });
      order.push(id);
    }
  }
  const kept = order.slice(0, maxSources);

  const keptGroups = kept
    .filter((x): x is string => typeof x === 'string')
    .map((id) => groups.get(id)!);
  const rows = await loadArticles(db, keptGroups);

  return kept.map((entry) => {
    if (typeof entry !== 'string') return entry;
    const { norm: n, article, hits: parts } = groups.get(entry)!;
    // isWithin keeps "art5-A" out of "art5".
    const all = rows.filter((r) => r.norm === n && isWithin(r.key, article));
    const live = all.filter((r) => r.text);
    const best = parts[0];
    const header = best.content.split('\n')[0];
    const citation =
      all.find((r) => r.key === article)?.citation ?? best.citation;
    const base = {
      chunkId: best.chunkId,
      norm: n,
      provisionKey: article,
      citation,
      score: best.score,
      ...(parts.some((h) => h.cited) ? { cited: true } : {}),
      provisionKeys: live.map((r) => r.key),
    };
    // Nothing stored for it (should not happen): keep the chunk as it was.
    if (live.length === 0) return best;

    const lines = live.map((r) => provisionLine({ ...r, text: r.text! }));
    if (lines.join('\n').length <= maxChars) {
      return {
        ...base,
        content: [header, ...lines].join('\n'),
        wholeArticle: true,
      };
    }

    // Too long: the caput and the parts the hits came from.
    const branches = [
      ...new Set(parts.map((h) => branchKey(h.provisionKey))),
    ].filter((b) => b !== article);
    const out: string[] = [header];
    let skipped = false;
    for (const [i, r] of live.entries()) {
      const keep =
        r.key === article || branches.some((b) => isWithin(r.key, b));
      if (keep) {
        if (skipped) out.push(OMITTED);
        out.push(lines[i]);
        skipped = false;
      } else skipped = true;
    }
    if (skipped) out.push(OMITTED);
    return {
      ...base,
      content: out.join('\n'),
      wholeArticle: false,
      covers: branches,
    };
  });
}
