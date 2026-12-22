import type { AnswerResult, StreamEvent } from '../types';
import { SseParser } from './sse';

const API_URL = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');

export const MAX_QUESTION_LENGTH = 2000;

export class ApiError extends Error {}

async function post(path: string, question: string, signal: AbortSignal) {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question }),
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(
      'Não foi possível falar com o servidor. Verifique sua conexão e tente de novo.',
    );
  }

  if (response.status === 429) {
    const seconds = Number(response.headers.get('retry-after'));
    throw new ApiError(
      seconds > 0
        ? `Muitas perguntas em pouco tempo. Tente de novo em ${seconds} segundos.`
        : 'Muitas perguntas em pouco tempo. Espere um minuto e tente de novo.',
    );
  }
  if (response.status === 400) {
    throw new ApiError('A pergunta não é válida. Escreva até 2000 caracteres.');
  }
  if (!response.ok) {
    throw new ApiError(
      'O servidor não conseguiu responder agora. Tente de novo em instantes.',
    );
  }
  return response;
}

const SERVER_ERROR =
  'O servidor não conseguiu responder agora. Tente de novo em instantes.';

/** The whole answer at once (POST /answer). */
export async function askQuestion(
  question: string,
  signal: AbortSignal,
): Promise<AnswerResult> {
  const response = await post('/answer', question, signal);
  return (await response.json()) as AnswerResult;
}

/**
 * The answer as it is made (POST /answer/stream): calls `onEvent` for each
 * event and resolves with the final result. Throws ApiError when the stream
 * fails or ends without one.
 */
export async function askQuestionStream(
  question: string,
  signal: AbortSignal,
  onEvent: (event: StreamEvent) => void,
): Promise<AnswerResult> {
  const response = await post('/answer/stream', question, signal);
  if (!response.body) throw new ApiError(SERVER_ERROR);

  const parser = new SseParser<StreamEvent>();
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let result: AnswerResult | undefined;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const event of parser.push(
        decoder.decode(value, { stream: true }),
      )) {
        if (event.type === 'error') throw new ApiError(SERVER_ERROR);
        if (event.type === 'result') result = event.result;
        onEvent(event);
      }
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(
      'A conexão foi interrompida antes do fim da resposta. Tente de novo.',
    );
  }
  if (!result) {
    throw new ApiError(
      'A conexão foi interrompida antes do fim da resposta. Tente de novo.',
    );
  }
  return result;
}
