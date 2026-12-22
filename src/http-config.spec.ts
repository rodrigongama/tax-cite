import { describe, expect, it } from 'vitest';
import {
  parseCorsOrigins,
  parseThrottle,
  parseTrustProxy,
} from './http-config.js';

describe('parseCorsOrigins', () => {
  it('allows no origin when unset or empty', () => {
    expect(parseCorsOrigins(undefined)).toEqual([]);
    expect(parseCorsOrigins('  ')).toEqual([]);
  });

  it('splits, trims and drops trailing slashes', () => {
    expect(
      parseCorsOrigins('https://app.example.com/, http://localhost:5173'),
    ).toEqual(['https://app.example.com', 'http://localhost:5173']);
  });
});

describe('parseThrottle', () => {
  it('defaults to 10 requests per minute', () => {
    expect(parseThrottle({})).toEqual({ limit: 10, ttl: 60_000 });
  });

  it('reads the limit and the window in seconds', () => {
    expect(
      parseThrottle({ THROTTLE_LIMIT: '5', THROTTLE_WINDOW_SECONDS: '30' }),
    ).toEqual({
      limit: 5,
      ttl: 30_000,
    });
  });

  it('rejects values that are not positive integers', () => {
    expect(() => parseThrottle({ THROTTLE_LIMIT: '0' })).toThrow(
      /THROTTLE_LIMIT/,
    );
    expect(() => parseThrottle({ THROTTLE_WINDOW_SECONDS: 'abc' })).toThrow(
      /THROTTLE_WINDOW_SECONDS/,
    );
  });
});

describe('parseTrustProxy', () => {
  it('defaults to no proxy and accepts a hop count', () => {
    expect(parseTrustProxy(undefined)).toBe(0);
    expect(parseTrustProxy('1')).toBe(1);
    expect(() => parseTrustProxy('-1')).toThrow(/TRUST_PROXY/);
  });
});
