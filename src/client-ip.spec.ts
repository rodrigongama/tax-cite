import { describe, expect, it } from 'vitest';
import { clientIp } from './client-ip.js';

describe('clientIp', () => {
  it('takes CF-Connecting-IP over req.ip', () => {
    expect(
      clientIp({
        headers: { 'cf-connecting-ip': '179.164.64.154' },
        ip: '172.71.190.94',
      }),
    ).toBe('179.164.64.154');
  });

  it('ignores X-Forwarded-For, whatever the client put in it', () => {
    expect(
      clientIp({
        headers: {
          'cf-connecting-ip': '179.164.64.154',
          'x-forwarded-for':
            '9.9.9.9,179.164.64.154, 172.64.222.168, 10.26.79.145',
        },
        ip: '172.64.222.168',
      }),
    ).toBe('179.164.64.154');
  });

  it('falls back to req.ip without the header or with a value that is not an IP', () => {
    expect(clientIp({ headers: {}, ip: '127.0.0.1' })).toBe('127.0.0.1');
    expect(
      clientIp({ headers: { 'cf-connecting-ip': 'abc' }, ip: '127.0.0.1' }),
    ).toBe('127.0.0.1');
    expect(
      clientIp({
        headers: { 'cf-connecting-ip': ['1.1.1.1', '2.2.2.2'] },
        ip: '127.0.0.1',
      }),
    ).toBe('127.0.0.1');
  });

  it('groups IPv6 addresses by /64, like the throttler default', () => {
    const a = clientIp({ headers: { 'cf-connecting-ip': '2804:14c::1' } });
    const b = clientIp({ headers: { 'cf-connecting-ip': '2804:14c::ffff' } });
    expect(a).toBe(b);
  });
});
