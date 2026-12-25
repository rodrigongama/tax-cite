const API_URL = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');

export type ReviewStage =
  | 'reading'
  | 'planning'
  | 'answering'
  | 'awaiting_review'
  | 'finishing'
  | 'done'
  | 'expired'
  | 'failed';

export type PointStatus =
  'answered' | 'refused' | 'clarify' | 'out_of_scope' | 'skipped' | 'failed';

export interface ReviewPoint {
  id: string;
  topic: string;
  tax?: string;
  basis: string;
  question: string | null;
  status: PointStatus;
  text: string;
  provisions: string[];
  sources: string[];
}

export interface ReviewDraft {
  contract: {
    number: string | null;
    subject: string;
    parties: { name: string; role: string | null }[];
  };
  pages: number;
  ocrPages: number;
  warnings: string[];
  points: ReviewPoint[];
  droppedPoints: number;
  plannerFailed: boolean;
  limitReached: 'cost' | 'calls' | null;
}

export interface ReviewReport {
  reviewer: string;
  reviewedAt: string;
  points: (Omit<ReviewPoint, 'status'> & { edited: boolean })[];
  discarded: number;
  note: string | null;
  disclaimer: string;
  markdown: string;
}

export interface Review {
  id: string;
  stage: ReviewStage;
  source: { pncpId?: string; documentId?: string };
  spent: { cost: number; calls: number };
  error: string | null;
  draft: ReviewDraft | null;
  report: ReviewReport | null;
}

export type Decision = 'approve' | 'edit' | 'discard';

export interface PointDecision {
  decision: Decision;
  text: string;
}

export const STAGE_LABELS: Record<ReviewStage, string> = {
  reading: 'Lendo o contrato',
  planning: 'Montando os pontos tributários',
  answering: 'Respondendo cada ponto com a lei',
  awaiting_review: 'Aguardando a sua revisão',
  finishing: 'Escrevendo o relatório',
  done: 'Revisão concluída',
  expired: 'Revisão expirada',
  failed: 'A revisão falhou',
};

export const STATUS_LABELS: Record<PointStatus, string> = {
  answered: 'Respondido',
  refused: 'Sem base legal',
  clarify: 'Pergunta ambígua',
  out_of_scope: 'Fora das normas',
  skipped: 'Não respondido (limite)',
  failed: 'Falhou',
};

/** Stages in which the review is still working: the screen keeps reading it. */
export const isRunning = (stage: ReviewStage) =>
  ['reading', 'planning', 'answering', 'finishing'].includes(stage);

/** Answered points start approved; the rest start discarded. */
export function defaultDecisions(
  points: ReviewPoint[],
): Record<string, PointDecision> {
  return Object.fromEntries(
    points.map((p) => [
      p.id,
      {
        decision: p.status === 'answered' ? 'approve' : 'discard',
        text: p.text,
      },
    ]),
  );
}

export class ReviewError extends Error {}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: { 'content-type': 'application/json' },
    });
  } catch {
    throw new ReviewError(
      'Não foi possível falar com o servidor. Verifique sua conexão e tente de novo.',
    );
  }
  if (response.status === 429) {
    throw new ReviewError(
      'Muitas revisões em pouco tempo. Espere um minuto e tente de novo.',
    );
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      message?: string | string[];
    } | null;
    const message = Array.isArray(body?.message)
      ? body.message.join(' ')
      : body?.message;
    throw new ReviewError(
      response.status < 500 && message
        ? message
        : 'O servidor não conseguiu responder agora. Tente de novo em instantes.',
    );
  }
  return (await response.json()) as T;
}

export const startReview = (pncpId: string) =>
  call<Review>('/reviews', {
    method: 'POST',
    body: JSON.stringify({ pncpId }),
  });

export const getReview = (id: string) =>
  call<Review>(`/reviews/${encodeURIComponent(id)}`);

export function decideReview(
  id: string,
  reviewer: string,
  decisions: Record<string, PointDecision>,
  note: string,
) {
  return call<Review>(`/reviews/${encodeURIComponent(id)}/decision`, {
    method: 'POST',
    body: decisionBody(reviewer, decisions, note),
  });
}

function decisionBody(
  reviewer: string,
  decisions: Record<string, PointDecision>,
  note: string,
) {
  return JSON.stringify({
    reviewer,
    decisions: Object.entries(decisions).map(([pointId, d]) => ({
      pointId,
      decision: d.decision,
      ...(d.decision === 'edit' ? { text: d.text } : {}),
    })),
    ...(note.trim() ? { note } : {}),
  });
}

export const reportUrl = (id: string) =>
  `${API_URL}/reviews/${encodeURIComponent(id)}/report.md`;
