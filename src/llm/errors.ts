import { APICallError, RetryError } from 'ai';

export class UnknownModelError extends Error {
  constructor(model: string, available: string[]) {
    super(
      available.length === 0
        ? `No models configured (requested "${model}").`
        : `Unknown model "${model}". Available: ${available.join(', ')}`,
    );
    this.name = 'UnknownModelError';
  }
}

/**
 * The model did not return a valid object.
 * - invalid: it did not match the schema after every attempt.
 * - truncated: it hit the output token limit, so retrying would cut it again.
 * - refused: it was blocked or refused, so retrying will not help.
 */
export class StructuredOutputError extends Error {
  constructor(
    readonly reason: 'invalid' | 'truncated' | 'refused',
    readonly attempts: number,
    detail: string,
  ) {
    super(
      `No valid structured output after ${attempts} attempt(s) (${reason}): ${detail}`,
    );
    this.name = 'StructuredOutputError';
  }
}

/**
 * The AI SDK message for provider failures is often just "Provider returned error".
 * The useful part (status code and body) sits on the APICallError, or on the
 * `lastError` of the RetryError the SDK throws after giving up, so it is added here.
 */
export function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const inner = RetryError.isInstance(error) ? error.lastError : error;
  if (!APICallError.isInstance(inner)) return error.message;
  const { statusCode, responseBody } = inner;
  if (statusCode === undefined && !responseBody) return error.message;
  const body = responseBody
    ? responseBody.replace(/\s+/g, ' ').slice(0, 400)
    : '';
  return `${error.message} [status ${statusCode ?? '?'}] ${body}`.trim();
}

/** The validation detail sits in `cause`; the error message alone is generic. */
export function describeInvalidOutput(error: unknown): string {
  const detail =
    error instanceof Error && error.cause instanceof Error
      ? error.cause.message
      : errorMessage(error);
  return detail.length > 500 ? `${detail.slice(0, 500)}...` : detail;
}
