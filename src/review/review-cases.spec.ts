import { describe, expect, it } from 'vitest';
import { readManifest } from '../contracts/contract-sources.js';
import { parseSource } from '../ingestion/ingest-norms.js';
import { NORM_SOURCES, loadSource } from '../ingestion/norm-sources.js';
import { loadReviewCases, reviewCaseProblems } from './review-eval.js';

const cases = loadReviewCases('evals/review/cases.json');

describe('review eval cases', () => {
  it('has one case per contract and no problems', () => {
    const contracts = readManifest().contracts.map((c) => c.id);
    expect(reviewCaseProblems(cases, contracts)).toEqual([]);
    expect(cases.map((c) => c.contract).sort()).toEqual([...contracts].sort());
  });

  // A typo in a key would count as a wrong answer forever.
  it('points only to provisions in force in the parsed corpus', () => {
    const inForce = new Set<string>();
    for (const source of NORM_SOURCES) {
      const { provisions } = parseSource(loadSource('data', source));
      for (const p of provisions) {
        if (p.status === 'vigente' && p.text)
          inForce.add(`${source.shortName}:${p.key}`);
      }
    }
    const unknown = cases
      .flatMap((c) => Object.values(c.expected?.points ?? {}))
      .flatMap((provisions) => provisions ?? [])
      .filter((ref) => !inForce.has(ref));
    expect(unknown).toEqual([]);
  }, 60_000);
});
