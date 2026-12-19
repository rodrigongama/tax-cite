import { and, asc, cosineDistance, eq, inArray, or, sql } from 'drizzle-orm';
import type { PgAsyncDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import {
  chunk,
  chunkSet,
  norm,
  provision,
  provisionVersion,
} from '../db/schema.js';
import { CHUNK_SET_NAME } from '../ingestion/ingest-norms.js';
import { type Citation, onlyCitation } from './citations.js';
import { articleKey, isWithin } from './provision-keys.js';
import type { SearchHit } from './search-methods.js';

type AnyDatabase = PgAsyncDatabase<PgQueryResultHKT>;

/** Chunks kept per cited provision: enough for the caput and its first parts. */
export const CHUNKS_PER_CITATION = 3;
/** Similarity gap under which two norms count as a tie for an article cited without its law. */
export const AMBIGUITY_MARGIN = 0.02;

export type CitationStatus =
  'found' | 'revogado' | 'vetado' | 'not_found' | 'ambiguous';

export interface ResolvedCitation extends Citation {
  status: CitationStatus;
  /** The norm used: the one in the question, or the closest to it when it named none. */
  resolvedNorm: string | null;
  resolvedBy?: 'question' | 'only_norm' | 'similarity';
  /** Norms that have this provision, when the question did not say which. */
  candidates?: string[];
  /** The source's note, e.g. "(Revogado pela Lei Complementar nº 227, de 2026)". */
  marker?: string | null;
}

export interface CitationResult {
  citations: ResolvedCitation[];
  /** Chunks of the cited provisions, in citation order, marked `cited`. */
  hits: SearchHit[];
}

/** Every chunk of the cited provision (or the whole article that holds it). */
async function chunksFor(
  db: AnyDatabase,
  normName: string,
  key: string,
  queryVector: number[] | undefined,
  chunkSetName: string,
): Promise<SearchHit[]> {
  const art = articleKey(key);
  const score = queryVector
    ? sql<number>`1 - (${cosineDistance(chunk.embedding, queryVector)})`
    : sql<number>`1`;
  const rows = await db
    .select({
      chunkId: chunk.id,
      norm: norm.shortName,
      provisionKey: provision.key,
      citation: provision.citation,
      content: chunk.content,
      wholeArticle: sql<boolean>`coalesce((${chunk.metadata}->>'wholeArticle')::boolean, false)`,
      score,
      position: provision.position,
    })
    .from(chunk)
    .innerJoin(chunkSet, eq(chunkSet.id, chunk.chunkSetId))
    .innerJoin(
      provisionVersion,
      eq(provisionVersion.id, chunk.provisionVersionId),
    )
    .innerJoin(provision, eq(provision.id, provisionVersion.provisionId))
    .innerJoin(norm, eq(norm.id, provision.normId))
    .where(
      and(
        eq(chunkSet.name, chunkSetName),
        eq(norm.shortName, normName),
        or(
          eq(provision.key, art),
          sql`${provision.key} like ${`${art}-%`}`,
          sql`${provision.key} like ${`${art}§%`}`,
        ),
      ),
    )
    .orderBy(asc(provision.position), asc(chunk.id));

  return rows
    .filter(
      (r) =>
        isWithin(r.provisionKey.replace(/~\d+$/, ''), key) ||
        (r.wholeArticle && isWithin(key, r.provisionKey)),
    )
    .slice(0, CHUNKS_PER_CITATION)
    .map(({ position: _position, ...hit }) => ({ ...hit, cited: true }));
}

/**
 * Looks up the cited provisions. A provision that is revoked or vetoed has no
 * chunk (only wording in force is indexed) but is reported with its status, so
 * the answer can say so. An article cited without its law is searched in every
 * norm; the one whose text is closest to the question wins, unless the question
 * is only the citation or two norms tie, which is reported as `ambiguous`.
 */
export async function resolveCitations(
  db: AnyDatabase,
  question: string,
  citations: Citation[],
  options: { queryVector?: number[]; chunkSetName?: string } = {},
): Promise<CitationResult> {
  const chunkSetName = options.chunkSetName ?? CHUNK_SET_NAME;
  const resolved: ResolvedCitation[] = [];
  const hits: SearchHit[] = [];
  if (citations.length === 0) return { citations: resolved, hits };

  const keys = [...new Set(citations.map((c) => c.key))];
  const rows = await db
    .select({
      norm: norm.shortName,
      key: provision.key,
      status: provisionVersion.status,
      marker: provisionVersion.marker,
    })
    .from(provision)
    .innerJoin(norm, eq(norm.id, provision.normId))
    .innerJoin(provisionVersion, eq(provisionVersion.provisionId, provision.id))
    .where(inArray(provision.key, keys));

  const bare = onlyCitation(question, citations);

  for (const c of citations) {
    const matches = rows.filter(
      (r) => r.key === c.key && (c.norm === null || r.norm === c.norm),
    );
    if (matches.length === 0) {
      resolved.push({ ...c, status: 'not_found', resolvedNorm: c.norm });
      continue;
    }

    let chosen = matches[0];
    let resolvedBy: ResolvedCitation['resolvedBy'] = 'question';
    if (c.norm === null && matches.length === 1) resolvedBy = 'only_norm';
    if (c.norm === null && matches.length > 1) {
      // Rank each norm by its closest chunk of that provision.
      const ranked = await Promise.all(
        matches.map(async (m) => {
          const found = await chunksFor(
            db,
            m.norm,
            c.key,
            options.queryVector,
            chunkSetName,
          );
          return { m, found, best: Math.max(-1, ...found.map((h) => h.score)) };
        }),
      );
      ranked.sort((a, b) => b.best - a.best);
      const tie =
        !options.queryVector ||
        bare ||
        ranked[0].best - ranked[1].best < AMBIGUITY_MARGIN;
      if (tie) {
        resolved.push({
          ...c,
          status: 'ambiguous',
          resolvedNorm: null,
          candidates: ranked.map((r) => r.m.norm),
        });
        for (const r of ranked) if (r.found[0]) hits.push(r.found[0]);
        continue;
      }
      chosen = ranked[0].m;
      resolvedBy = 'similarity';
    }

    const status: CitationStatus =
      chosen.status === 'vigente'
        ? 'found'
        : chosen.status === 'vetado'
          ? 'vetado'
          : 'revogado';
    resolved.push({
      ...c,
      status,
      resolvedNorm: chosen.norm,
      resolvedBy,
      marker: chosen.marker,
    });
    if (status === 'found') {
      hits.push(
        ...(await chunksFor(
          db,
          chosen.norm,
          c.key,
          options.queryVector,
          chunkSetName,
        )),
      );
    }
  }
  return { citations: resolved, hits };
}

/** Cited chunks first, then the search results, each chunk once, at most `k`. */
export function mergeCited(
  cited: SearchHit[],
  found: SearchHit[],
  k: number,
): SearchHit[] {
  const seen = new Set<number>();
  const out: SearchHit[] = [];
  for (const hit of [...cited, ...found]) {
    if (seen.has(hit.chunkId)) continue;
    seen.add(hit.chunkId);
    out.push(hit);
    if (out.length === k) break;
  }
  return out;
}
