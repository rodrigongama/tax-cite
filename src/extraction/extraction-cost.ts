/** What `npm run extract` records for one contract (`usage` in its output). */
export interface ExtractionUsage {
  calls: number;
  ms: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  /** US$, as the provider billed it. */
  cost: number;
}

export interface Spread {
  mean: number;
  median: number;
  min: number;
  max: number;
}

export interface CostReport {
  documents: number;
  calls: number;
  /** US$ per contract. */
  cost: Spread;
  /** Seconds of model time per contract (OCR not included). */
  seconds: Spread;
  inputTokens: Spread;
  outputTokens: Spread;
  /** Share of the output tokens spent on reasoning. */
  reasoningShare: number;
  /** US$ for 1,000 contracts like these, at the mean. */
  per1000: number;
}

function spread(values: number[]): Spread {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return {
    mean: values.reduce((a, b) => a + b, 0) / values.length,
    median:
      sorted.length % 2 === 1
        ? sorted[mid]
        : (sorted[mid - 1] + sorted[mid]) / 2,
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
}

/** Cost and time per contract of one extraction run. */
export function costReport(usages: ExtractionUsage[]): CostReport {
  if (usages.length === 0) throw new Error('No usage to report');
  const sum = (f: (u: ExtractionUsage) => number) =>
    usages.reduce((total, u) => total + f(u), 0);
  const cost = spread(usages.map((u) => u.cost));
  const output = sum((u) => u.outputTokens);
  return {
    documents: usages.length,
    calls: sum((u) => u.calls),
    cost,
    seconds: spread(usages.map((u) => u.ms / 1000)),
    inputTokens: spread(usages.map((u) => u.inputTokens)),
    outputTokens: spread(usages.map((u) => u.outputTokens)),
    reasoningShare: output === 0 ? 0 : sum((u) => u.reasoningTokens) / output,
    per1000: cost.mean * 1000,
  };
}
