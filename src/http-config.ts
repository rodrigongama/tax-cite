/** HTTP settings read from the environment, kept pure so they can be tested. */

import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import { raw } from 'express';
import { clientIp } from './client-ip.js';

/** CORS_ORIGIN: comma-separated list of allowed origins. Unset or empty: no CORS. */
export function parseCorsOrigins(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export const DEFAULT_THROTTLE_LIMIT = 5;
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

/**
 * MCP_THROTTLE_LIMIT requests to /mcp per THROTTLE_WINDOW_SECONDS, per IP.
 * Higher than the answer route's: a client lists the tools before it calls
 * one, and most tools cost no model call. Default 30.
 */
export function parseMcpThrottleLimit(
  env: Record<string, string | undefined>,
): number {
  return positiveInteger('MCP_THROTTLE_LIMIT', env.MCP_THROTTLE_LIMIT, 30);
}

/** Options of the global rate limit: per client IP (see `clientIp`), from the environment. */
export function throttlerOptions(
  env: Record<string, string | undefined>,
): ThrottlerModuleOptions {
  const { limit, ttl } = parseThrottle(env);
  return {
    throttlers: [{ limit, ttl }],
    getTracker: (req) => clientIp(req as never),
  };
}

/**
 * TRUST_PROXY: how many proxies sit in front of the app (0 = none). Sets `req.ip`,
 * which the rate limit uses only when CF-Connecting-IP is missing.
 */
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

/** Uploaded documents arrive as the raw body (PDF or XML), up to 20 MB: mounted on /documents. */
export const documentBodyParser = () =>
  raw({
    type: [
      'application/pdf',
      'application/xml',
      'text/xml',
      'application/octet-stream',
    ],
    limit: '20mb',
  });
