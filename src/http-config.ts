/** HTTP settings read from the environment, kept pure so they can be tested. */

/** CORS_ORIGIN: comma-separated list of allowed origins. Unset or empty: no CORS. */
export function parseCorsOrigins(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export const DEFAULT_THROTTLE_LIMIT = 10;
export const DEFAULT_THROTTLE_WINDOW_SECONDS = 60;

function positiveInteger(
  name: string,
  value: string | undefined,
  fallback: number,
) {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer, got "${value}".`);
  }
  return parsed;
}

/** THROTTLE_LIMIT requests per THROTTLE_WINDOW_SECONDS, per IP. */
export function parseThrottle(env: Record<string, string | undefined>) {
  return {
    limit: positiveInteger(
      'THROTTLE_LIMIT',
      env.THROTTLE_LIMIT,
      DEFAULT_THROTTLE_LIMIT,
    ),
    ttl:
      positiveInteger(
        'THROTTLE_WINDOW_SECONDS',
        env.THROTTLE_WINDOW_SECONDS,
        DEFAULT_THROTTLE_WINDOW_SECONDS,
      ) * 1000,
  };
}

/** TRUST_PROXY: how many proxies sit in front of the app (0 = none). */
export function parseTrustProxy(value: string | undefined): number {
  if (value === undefined || value === '') return 0;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(
      `TRUST_PROXY must be a non-negative integer, got "${value}".`,
    );
  }
  return parsed;
}
