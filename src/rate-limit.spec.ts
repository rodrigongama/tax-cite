import { type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AnswerController } from './answer/answer.controller.js';
import { AnswerService } from './answer/answer.service.js';

describe('rate limit on /answer', () => {
  let app: INestApplication;

  afterEach(async () => {
    await app.close();
  });

  it('answers 429 with Retry-After after the limit', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot({ throttlers: [{ limit: 2, ttl: 60_000 }] }),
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
    await app.init();

    const send = () =>
      request(app.getHttpServer()).post('/answer').send({ question: 'x' });
    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(201);
    const blocked = await send();
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
  });
});
