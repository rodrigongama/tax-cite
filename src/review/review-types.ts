import { z } from 'zod';
import {
  TAX_CLAUSE_TOPICS,
  WITHHELD_TAXES,
  type ContractExtraction,
} from '../extraction/contract-schema.js';

/** Limits of one review. A run stops calling the model once it reaches one. */
export const REVIEW_LIMITS = {
  /** Tax points answered per contract. */
  maxPoints: 12,
  /** US$ per review, failed attempts included. */
  maxCost: 0.05,
  /** Model calls per review, failed attempts included. */
  maxCalls: 40,
  /** How long the draft waits for a person before the review expires. */
  reviewWindow: '14d',
  /** Reading: OCR, then an extraction call and its repair, 150 s each at most. */
  readTimeout: '8m',
  planTimeout: '2m',
  answerTimeout: '2m',
  /** How long a finished review (and its history) is kept. */
  keepDays: 30,
} as const;

/** What a tax point is about: a clause topic, or where the service is performed. */
export const POINT_TOPICS = [...TAX_CLAUSE_TOPICS, 'service_location'] as const;
export type PointTopic = (typeof POINT_TOPICS)[number];

/** `withholding:ISS` for a named withheld tax, else the topic. Used to compare points with the answer key. */
export function pointKey(p: { topic: PointTopic; tax?: string | null }) {
  return p.topic === 'withholding' && p.tax ? `withholding:${p.tax}` : p.topic;
}

/** A point found in the extraction, before any question is asked. */
export interface PointSeed {
  id: string;
  topic: PointTopic;
  tax?: (typeof WITHHELD_TAXES)[number];
  /** What in the contract raised the point, in Portuguese ("Cláusula 8.3"). */
  basis: string;
  /** Asked when the planner does not give a better question. */
  defaultQuestion: string;
  /**
   * Set when code decides the question, and the planner does not see the
   * point: the question asked as written, or null for a point the three laws
   * do not govern (the withholding of a named tax other than IBS and CBS).
   */
  fixedQuestion?: string | null;
}

export type PointStatus =
  | 'answered'
  | 'refused'
  | 'clarify'
  /** The question is outside the norms TaxCite holds (CTN, LC 214/2025, LC 227/2026). */
  | 'out_of_scope'
  /** Not asked: the review reached its cost or call limit. */
  | 'skipped'
  | 'failed';

export interface ReviewPoint {
  id: string;
  topic: PointTopic;
  tax?: string;
  basis: string;
  question: string | null;
  status: PointStatus;
  /** The answer, the refusal or why it was not answered, in Portuguese. */
  text: string;
  /** "LC 214/2025, art. 26, IV", as the answer declared them (only checked ones). */
  provisions: string[];
  /** Provision keys of `provisions`, "LC 214/2025:art26-IV". */
  provisionKeys: string[];
  /** Citations of the sources the answer used. */
  sources: string[];
}

export interface ReviewSpent {
  cost: number;
  calls: number;
}

/** What the person reviews. */
export interface ReviewDraft {
  contract: {
    number: string | null;
    subject: string;
    parties: { name: string; role: string | null }[];
    totalValue: ContractExtraction['totalValue'];
    startDate: string | null;
    endDate: string | null;
  };
  pages: number;
  ocrPages: number;
  /** Extraction checks still failing: check these fields in the contract first. */
  warnings: string[];
  points: ReviewPoint[];
  /** Points found but not kept because of `REVIEW_LIMITS.maxPoints`. */
  droppedPoints: number;
  /** Set when the planner failed and the default questions were used. */
  plannerFailed: boolean;
  /** Set when a limit stopped the review from asking every point. */
  limitReached: 'cost' | 'calls' | null;
  spent: ReviewSpent;
}

export const DECISIONS = ['approve', 'edit', 'discard'] as const;

export const reviewDecisionSchema = z.object({
  /** Who reviewed: kept in the report. */
  reviewer: z.string().trim().min(2).max(120),
  decisions: z
    .array(
      z.object({
        pointId: z.string().min(1).max(40),
        decision: z.enum(DECISIONS),
        /** The corrected text, for `edit`. */
        text: z.string().trim().min(1).max(4000).optional(),
      }),
    )
    .min(1)
    .max(REVIEW_LIMITS.maxPoints),
  note: z.string().trim().max(2000).optional(),
});
export type ReviewDecision = z.infer<typeof reviewDecisionSchema>;

export interface ReportPoint {
  id: string;
  topic: PointTopic;
  tax?: string;
  basis: string;
  question: string | null;
  /** The text the reviewer approved or wrote. */
  text: string;
  edited: boolean;
  provisions: string[];
  sources: string[];
}

export interface ReviewReport {
  reviewer: string;
  reviewedAt: string;
  contract: ReviewDraft['contract'];
  points: ReportPoint[];
  discarded: number;
  note: string | null;
  disclaimer: string;
  markdown: string;
}

/** Where the contract comes from, and who asked. */
export interface ReviewInput {
  source: { documentId: string } | { pncpId: string };
  keyId: string | null;
}
