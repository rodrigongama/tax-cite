import { isIP } from 'node:net';
import { DEFAULT_IPV6_SUBNET_PREFIX, normalizeIp } from '@nestjs/throttler';

/**
 * Header Cloudflare sets to the address that connected to it. On Render every
 * request comes through Cloudflare, which overwrites this header and rejects
 * requests that already carry it (403), so a client cannot choose its value.
 */
export const CLIENT_IP_HEADER = 'cf-connecting-ip';

interface RequestLike {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
}

/**
 * The address the rate limit counts requests by.
 *
 * Not `req.ip` from X-Forwarded-For: on Render the chain is client, Cloudflare
 * edge, Render's internal proxy and a proxy on the instance, and the client's
 * own X-Forwarded-For is kept in front of it. A hop count (`trust proxy`) that
 * is off by one gives the Cloudflare edge, which changes between requests and
 * is shared by unrelated users. Without the header (local runs, tests), `req.ip`.
 * IPv6 addresses are grouped by /64, as the throttler does by default.
 */
export function clientIp(req: RequestLike): string {
  const header = req.headers[CLIENT_IP_HEADER];
  const value = typeof header === 'string' ? header.trim() : '';
  const ip = isIP(value) ? value : (req.ip ?? '');
  return normalizeIp(ip, DEFAULT_IPV6_SUBNET_PREFIX);
}
