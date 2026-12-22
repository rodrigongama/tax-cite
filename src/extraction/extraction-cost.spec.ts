import { describe, expect, it } from 'vitest';
import { costReport, type ExtractionUsage } from './extraction-cost.js';

const usage = (cost: number, ms: number, calls = 1): ExtractionUsage => ({
  calls,
  ms,
  inputTokens: 10_000,
  outputTokens: 2_000,
  reasoningTokens: 1_500,
  cost,
});

describe('costReport', () => {
  it('reports cost and time per contract, and 1,000 contracts at the mean', () => {
    const r = costReport([
      usage(0.001, 10_000),
      usage(0.002, 20_000),
      usage(0.006, 60_000, 2),
    ]);
    expect(r.documents).toBe(3);
    expect(r.calls).toBe(4);
    expect(r.cost.mean).toBeCloseTo(0.003);
    expect(r.cost.median).toBe(0.002);
    expect(r.cost.min).toBe(0.001);
    expect(r.cost.max).toBe(0.006);
    expect(r.seconds.median).toBe(20);
    expect(r.reasoningShare).toBe(0.75);
    expect(r.per1000).toBeCloseTo(3);
  });

  it('takes the middle of two for an even count', () => {
    expect(costReport([usage(1, 0), usage(3, 0)]).cost.median).toBe(2);
  });

  it('refuses an empty run', () => {
    expect(() => costReport([])).toThrow('No usage');
  });
});
