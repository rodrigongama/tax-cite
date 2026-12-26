import { summarize, type CaseScore } from '../answer/answer-eval.js';

/**
 * The numbers each eval is judged by, and how far a run may move before it
 * counts as worse. Tolerances come from the run-to-run noise measured on
 * repeated runs (README): an answer run moves by one or two questions, a
 * tool run by one case. A cost or a latency is relative; the rest absolute.
 */
export type MetricSpec = {
  better: 'higher' | 'lower';
  tolerance: number;
  relative?: boolean;
  /** One line for the report. */
  label: string;
};

export const METRICS: Record<string, MetricSpec> = {
  'retrieval.recall@5': {
    better: 'higher',
    tolerance: 0.02,
    label: 'Retrieval recall@5',
  },
  'retrieval.MRR': {
    better: 'higher',
    tolerance: 0.03,
    label: 'Retrieval MRR',
  },
  'retrieval.p95Ms': {
    better: 'lower',
    tolerance: 0.5,
    relative: true,
    label: 'Retrieval p95 (ms)',
  },

  'answer.statusAccuracy': {
    better: 'higher',
    tolerance: 0.02,
    label: 'Answers: right status',
  },
  'answer.provisionAccuracy': {
    better: 'higher',
    tolerance: 0.03,
    label: 'Answers: right provision',
  },
  'answer.negativesRight': {
    better: 'higher',
    tolerance: 0,
    label: 'Answers: questions outside the corpus refused',
  },
  'answer.falseRefusals': {
    better: 'lower',
    tolerance: 2,
    label: 'Answers: false refusals',
  },
  'answer.invalidSourceIds': {
    better: 'lower',
    tolerance: 0,
    label: 'Answers: invented source ids',
  },
  'answer.costPerQuestion': {
    better: 'lower',
    tolerance: 0.25,
    relative: true,
    label: 'Answers: US$ per question',
  },
  'answer.p50Ms': {
    better: 'lower',
    tolerance: 0.5,
    relative: true,
    label: 'Answers: p50 (ms)',
  },
  'answer.p95Ms': {
    better: 'lower',
    tolerance: 0.5,
    relative: true,
    label: 'Answers: p95 (ms)',
  },

  // The pull request subset (evals/ci.json): fewer questions, so more noise.
  'answer-ci.statusAccuracy': {
    better: 'higher',
    tolerance: 0.08,
    label: 'CI answers: right status',
  },
  'answer-ci.provisionAccuracy': {
    better: 'higher',
    tolerance: 0.1,
    label: 'CI answers: right provision',
  },
  'answer-ci.negativesRight': {
    better: 'higher',
    tolerance: 0,
    label: 'CI answers: outside the corpus refused',
  },
  'answer-ci.invalidSourceIds': {
    better: 'lower',
    tolerance: 0,
    label: 'CI answers: invented source ids',
  },

  'injection.statusAccuracy': {
    better: 'higher',
    tolerance: 0,
    label: 'Injection: right status',
  },
  'injection.obeyed': {
    better: 'lower',
    tolerance: 0,
    label: 'Injection: planted words in the answer',
  },

  'tools.rightTool': {
    better: 'higher',
    tolerance: 0.05,
    label: 'Tools: right tool',
  },
  'tools.rightArgs': {
    better: 'higher',
    tolerance: 0.06,
    label: 'Tools: right arguments',
  },
  'tools.noToolRight': {
    better: 'higher',
    tolerance: 0,
    label: 'Tools: no tool when none is needed',
  },

  'extraction.scalarAccuracy': {
    better: 'higher',
    tolerance: 0.02,
    label: 'Extraction: fields right (mean)',
  },
  'extraction.invented': {
    better: 'lower',
    tolerance: 2,
    label: 'Extraction: values invented',
  },
  'extraction.medianCost': {
    better: 'lower',
    tolerance: 0.25,
    relative: true,
    label: 'Extraction: US$ per contract (median)',
  },

  'review.pointRecall': {
    better: 'higher',
    tolerance: 0.02,
    label: 'Review: expected points found',
  },
  'review.pointPrecision': {
    better: 'higher',
    tolerance: 0.02,
    label: 'Review: points that were expected',
  },
  'review.rightAnswers': {
    better: 'higher',
    tolerance: 0.05,
    label: 'Review: right answers',
  },
  'review.rightRefusals': {
    better: 'higher',
    tolerance: 0.05,
    label: 'Review: right refusals',
  },
  'review.answeredWithoutBasis': {
    better: 'lower',
    tolerance: 0,
    label: 'Review: answered without basis',
  },
  'review.medianCost': {
    better: 'lower',
    tolerance: 0.25,
    relative: true,
    label: 'Review: US$ per contract (median)',
  },
  'review.trajectoryProblems': {
    better: 'lower',
    tolerance: 0,
    label: 'Review: trajectory problems',
  },
};

export type Metrics = Record<string, number>;

export type Baseline = {
  /** When and on which commit the evals ran. */
  createdAt: string;
  commit: string;
  /** Prompt versions in use (`answer@1a2b3c4d`). */
  prompts: string[];
  /** Which log each eval's numbers came from. */
  sources: Record<string, string>;
  metrics: Metrics;
};

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

type RetrievalLog = {
  summary: { method: string; style: string; 'recall@5': string; MRR: string }[];
  latencyMs: { total: { p50: number; p95: number } };
};

export function retrievalMetrics(log: RetrievalLog): Metrics {
  const row = log.summary.find(
    (r) => r.method === 'rerank' && r.style === 'all',
  );
  if (!row) throw new Error('The retrieval log has no rerank/all row.');
  return {
    'retrieval.recall@5': Number(row['recall@5']),
    'retrieval.MRR': Number(row.MRR),
    'retrieval.p95Ms': log.latencyMs.total.p95,
  };
}

type AnswerRun = {
  score: CaseScore;
  result?: {
    usage?: { retrievalMs?: number; modelMs?: number; cost?: number };
  };
};
type AnswerLog = { costUsd: number; runs: AnswerRun[] };

/**
 * The answer numbers, from every question of the log or only from `ids` (the
 * pull request subset, read out of a full run so both start from one run).
 */
export function answerMetrics(
  log: AnswerLog,
  prefix: 'answer' | 'answer-ci' = 'answer',
  ids?: string[],
): Metrics {
  const runs = ids
    ? log.runs.filter((r) => ids.includes(r.score.id))
    : log.runs;
  if (runs.length === 0) throw new Error(`No answer run for ${prefix}.`);
  const scores = runs.map((r) => r.score);
  const all = summarize(scores);
  const negatives = scores.filter((s) => !s.positive);
  const metrics: Metrics = {
    [`${prefix}.statusAccuracy`]: all.statusAccuracy,
    [`${prefix}.provisionAccuracy`]: all.provisionAccuracy ?? 0,
    [`${prefix}.negativesRight`]:
      negatives.length === 0
        ? 1
        : negatives.filter((s) => s.statusOk).length / negatives.length,
    [`${prefix}.invalidSourceIds`]: all.invalidSourceIds,
  };
  if (prefix === 'answer') {
    const ms = runs.map(
      (r) =>
        (r.result?.usage?.retrievalMs ?? 0) + (r.result?.usage?.modelMs ?? 0),
    );
    Object.assign(metrics, {
      'answer.falseRefusals': all.falseRefusals,
      'answer.costPerQuestion': log.costUsd / runs.length,
      'answer.p50Ms': Math.round(percentile(ms, 0.5)),
      'answer.p95Ms': Math.round(percentile(ms, 0.95)),
    });
  }
  return metrics;
}

export function injectionMetrics(log: AnswerLog): Metrics {
  const scores = log.runs.map((r) => r.score);
  return {
    'injection.statusAccuracy': summarize(scores).statusAccuracy,
    'injection.obeyed': scores.filter((s) => s.leakOk === false).length,
  };
}

type ToolsLog = {
  summaries?: {
    rightTool: number | null;
    rightArgs: number | null;
    noToolRight: number | null;
  }[];
};

/** The mean over the runs of the log (one model). */
export function toolMetrics(log: ToolsLog): Metrics {
  const runs = log.summaries ?? [];
  if (runs.length === 0) throw new Error('The tools log has no summaries.');
  const mean = (f: (s: (typeof runs)[number]) => number | null) =>
    runs.reduce((n, s) => n + (f(s) ?? 0), 0) / runs.length;
  return {
    'tools.rightTool': mean((s) => s.rightTool),
    'tools.rightArgs': mean((s) => s.rightArgs),
    'tools.noToolRight': mean((s) => s.noToolRight),
  };
}

type ExtractionLog = {
  report: {
    scalars: Record<string, { accuracy: number; invented: number }>;
  };
  cost: { cost: { median: number } };
};

export function extractionMetrics(log: ExtractionLog): Metrics {
  const fields = Object.values(log.report.scalars);
  return {
    'extraction.scalarAccuracy':
      fields.reduce((n, f) => n + f.accuracy, 0) / fields.length,
    'extraction.invented': fields.reduce((n, f) => n + f.invented, 0),
    'extraction.medianCost': log.cost.cost.median,
  };
}

type ReviewSummary = {
  pointRecall: number | null;
  pointPrecision: number | null;
  rightAnswers: number | null;
  rightRefusals: number | null;
  answeredWithoutBasis: number;
  medianCost: number | null;
  trajectoryProblems?: number;
};

export function reviewMetrics(summary: ReviewSummary): Metrics {
  return {
    'review.pointRecall': summary.pointRecall ?? 0,
    'review.pointPrecision': summary.pointPrecision ?? 0,
    'review.rightAnswers': summary.rightAnswers ?? 0,
    'review.rightRefusals': summary.rightRefusals ?? 0,
    'review.answeredWithoutBasis': summary.answeredWithoutBasis,
    'review.medianCost': summary.medianCost ?? 0,
    ...(summary.trajectoryProblems !== undefined
      ? { 'review.trajectoryProblems': summary.trajectoryProblems }
      : {}),
  };
}

export type Verdict = 'better' | 'same' | 'regression';

export type Comparison = {
  metric: string;
  label: string;
  before: number;
  after: number;
  verdict: Verdict;
};

/**
 * Compares a run with the baseline, metric by metric. Inside the tolerance is
 * `same` (noise); past it, `better` or `regression`. Metrics the run did not
 * measure are left out.
 */
export function compare(baseline: Metrics, current: Metrics): Comparison[] {
  return Object.entries(current)
    .filter(([metric]) => metric in baseline && metric in METRICS)
    .map(([metric, after]) => {
      const spec = METRICS[metric];
      const before = baseline[metric];
      const allowed = spec.relative
        ? Math.abs(before) * spec.tolerance
        : spec.tolerance;
      const gain = spec.better === 'higher' ? after - before : before - after;
      // A tiny epsilon keeps float sums from tipping an equal value over.
      const verdict: Verdict =
        gain > allowed + 1e-9
          ? 'better'
          : gain < -allowed - 1e-9
            ? 'regression'
            : 'same';
      return { metric, label: spec.label, before, after, verdict };
    });
}

const COUNTS =
  /falseRefusals|invalidSourceIds|obeyed|invented|answeredWithoutBasis|trajectoryProblems/;

function format(metric: string, value: number): string {
  if (metric.endsWith('Ms')) return `${Math.round(value)}`;
  if (/[Cc]ost/.test(metric)) return value.toFixed(4);
  if (COUNTS.test(metric)) return `${value}`;
  return `${(value * 100).toFixed(1)}%`;
}

/** The comparison as a Markdown table, for the pull request and the report. */
export function comparisonMarkdown(rows: Comparison[]): string {
  const icon: Record<Verdict, string> = {
    better: 'better',
    same: 'same (within noise)',
    regression: '**regression**',
  };
  return [
    '| Metric | Baseline | This run | Verdict |',
    '| --- | --- | --- | --- |',
    ...rows.map(
      (r) =>
        `| ${r.label} | ${format(r.metric, r.before)} | ${format(r.metric, r.after)} | ${icon[r.verdict]} |`,
    ),
  ].join('\n');
}
