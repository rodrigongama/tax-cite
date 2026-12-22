import { type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AnswerController } from './answer/answer.controller.js';
import { AnswerService } from './answer/answer.service.js';
import { throttlerOptions } from './http-config.js';

// The headers a request carries on Render, as logged in production: the client,
// then the Cloudflare edge (it changes between requests), then Render's proxy.
const behindRender = (client: string, edge: string, forged?: string) => ({
  'cf-connecting-ip': client,
  'x-forwarded-for': [forged, client, edge, '10.26.79.145']
    .filter(Boolean)
    .join(', '),
});

describe('rate limit on /answer', () => {
  let app: INestApplication;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot(
          throttlerOptions({
            THROTTLE_LIMIT: '2',
            THROTTLE_WINDOW_SECONDS: '60',
          }),
        ),
      ],
      controllers: [AnswerController],
      providers: [
        {
          provide: AnswerService,
          useValue: { answer: async () => ({ status: 'refused' }) },
        },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    // As in production: trust some proxies, but not as many as there are.
    app.getHttpAdapter().getInstance().set('trust proxy', 2);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  const send = (headers: Record<string, string> = {}) =>
    request(app.getHttpServer())
      .post('/answer')
      .set(headers)
      .send({ question: 'x' });

  it('answers 429 with Retry-After after the limit', async () => {
    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(201);
    const blocked = await send();
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
  });

  it('counts one client across Cloudflare edges', async () => {
    const client = '179.164.64.154';
    expect((await send(behindRender(client, '172.71.190.94'))).status).toBe(
      201,
    );
    expect((await send(behindRender(client, '172.64.222.168'))).status).toBe(
      201,
    );
    expect((await send(behindRender(client, '162.158.3.30'))).status).toBe(429);
  });

  it('ignores a forged X-Forwarded-For', async () => {
    const client = '179.164.64.154';
    for (const forged of ['9.9.9.1', '9.9.9.2']) {
      expect(
        (await send(behindRender(client, '172.71.190.94', forged))).status,
      ).toBe(201);
    }
    expect(
      (await send(behindRender(client, '172.71.190.94', '9.9.9.3'))).status,
    ).toBe(429);
  });

  it('does not make two clients on the same edge share a limit', async () => {
    const edge = '172.71.190.94';
    expect((await send(behindRender('179.164.64.154', edge))).status).toBe(201);
    expect((await send(behindRender('179.164.64.154', edge))).status).toBe(201);
    expect((await send(behindRender('200.1.1.1', edge))).status).toBe(201);
  });
});
