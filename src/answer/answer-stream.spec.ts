import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { AnswerController } from './answer.controller.js';
import { type AnswerStreamEvent, AnswerService } from './answer.service.js';

describe('POST /answer/stream', () => {
  let app: INestApplication;

  afterEach(async () => {
    await app.close();
  });

  async function start(events: () => AsyncGenerator<AnswerStreamEvent>) {
    const moduleRef = await Test.createTestingModule({
      controllers: [AnswerController],
      providers: [
        { provide: AnswerService, useValue: { answerStream: events } },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  }

  /** The `data:` payloads of an event stream body. */
  const parse = (body: string) =>
    body
      .split('\n\n')
      .filter(Boolean)
      .map((frame) => JSON.parse(frame.replace(/^data: /, '')));

  it('sends each event as a data frame and adds the review note to the result', async () => {
    await start(async function* () {
      yield { type: 'delta', text: 'Cinco anos' };
      yield {
        type: 'result',
        result: {
          status: 'answered',
          text: 'Cinco anos',
          sources: [],
          citations: [],
        },
      };
    });

    const res = await request(app.getHttpServer())
      .post('/answer/stream')
      .send({ question: 'Qual o prazo?' })
      .buffer(true)
      .parse((r, done) => {
        let data = '';
        r.on('data', (chunk) => (data += chunk));
        r.on('end', () => done(null, data));
      });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/event-stream/);
    expect(res.headers['x-accel-buffering']).toBe('no');
    const events = parse(res.body as string);
    expect(events.map((e) => e.type)).toEqual(['delta', 'result']);
    expect(events[1].result.reviewNote).toMatch(/revise/);
  });

  it('ends the stream with an error event when the answer fails', async () => {
    await start(async function* () {
      yield { type: 'delta', text: 'Cinco' };
      throw new Error('the model is down');
    });

    const res = await request(app.getHttpServer())
      .post('/answer/stream')
      .send({ question: 'Qual o prazo?' })
      .buffer(true)
      .parse((r, done) => {
        let data = '';
        r.on('data', (chunk) => (data += chunk));
        r.on('end', () => done(null, data));
      });

    const events = parse(res.body as string);
    expect(events.at(-1)).toEqual({
      type: 'error',
      message: 'the model is down',
    });
  });

  it('rejects a bad question with a plain 400', async () => {
    await start(async function* () {});
    const res = await request(app.getHttpServer())
      .post('/answer/stream')
      .send({ question: '   ' });
    expect(res.status).toBe(400);
  });
});
