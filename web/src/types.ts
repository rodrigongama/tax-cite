// Mirrors AnswerResult in ../src/answer/answer.service.ts (only what the UI reads).
export type AnswerStatus = 'answered' | 'refused' | 'clarify';

export interface AnswerSource {
  id: string;
  /** "LC 214/2025, art. 11, § 9º" */
  citation: string;
  norm: string;
  provisionKey: string;
  /** The question cited this provision. */
  cited: boolean;
  /** The text the model read, with its context header. */
  content: string;
}

export interface AnswerProvision {
  raw: string;
  norm: string;
  key: string;
}

export interface AnswerResult {
  status: AnswerStatus;
  text: string;
  sources: AnswerSource[];
  refusalReason?: string;
  /** Norms to choose from when status is "clarify". */
  candidates?: string[];
  provisions?: AnswerProvision[];
  reviewNote: string;
}

/** What POST /answer/stream sends, one JSON object per event. */
export type StreamEvent =
  | { type: 'sources'; sources: AnswerSource[] }
  | { type: 'delta'; text: string }
  | { type: 'reset' }
  | { type: 'result'; result: AnswerResult }
  | { type: 'error'; message: string };
