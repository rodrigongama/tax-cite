import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Post,
  Res,
} from '@nestjs/common';
import { Authenticate, CurrentUser } from '@nestjs/authentication';
import type { Response } from 'express';
import { type Client, requireScope } from '../auth/client.js';
import { errorMessage } from '../llm/errors.js';
import { AnswerService, REVIEW_NOTE } from './answer.service.js';

const MAX_QUESTION_LENGTH = 2000;

// Open to callers without a key, as the public demo is; a key must have the scope.
@Authenticate({ optional: true })
@Controller('answer')
export class AnswerController {
  constructor(private readonly answers: AnswerService) {}

  /** POST /answer { "question": "..." } */
  @Post()
  async answer(
    @Body() body: { question?: unknown },
    @CurrentUser() client: Client | null,
  ) {
    requireScope(client, 'answer');
    const question = this.validQuestion(body);
    try {
      return {
        // A caller without a key asks about public law: its answer may be cached.
        ...(await this.answers.answer(question, { cache: client === null })),
        reviewNote: REVIEW_NOTE,
      };
    } catch (error) {
      throw new BadGatewayException(errorMessage(error));
    }
  }

  /**
   * POST /answer/stream { "question": "..." }: the same answer as server-sent
   * events (`sources`, `delta`, `reset`, `result`, `error`; each one's data is
   * JSON with a "type"). It is a POST so the question stays out of URLs and
   * logs, which means the browser reads it with fetch, not EventSource.
   */
  @Post('stream')
  async stream(
    @Body() body: { question?: unknown },
    @CurrentUser() client: Client | null,
    @Res() res: Response,
  ) {
    requireScope(client, 'answer');
    // Validated before any header goes out, so a bad question is a plain 400.
    const question = this.validQuestion(body);

    // A client that leaves cancels the model call, which would still be billed.
    const abort = new AbortController();
    res.on('close', () => abort.abort());

    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // Tells nginx-style proxies not to hold the stream back.
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    const send = (event: unknown) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    try {
      for await (const event of this.answers.answerStream(
        question,
        abort.signal,
        { cache: client === null },
      )) {
        send(
          event.type === 'result'
            ? { ...event, result: { ...event.result, reviewNote: REVIEW_NOTE } }
            : event,
        );
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        send({ type: 'error', message: errorMessage(error) });
      }
    } finally {
      res.end();
    }
  }

  private validQuestion(body: { question?: unknown } | undefined): string {
    const question = body?.question;
    if (typeof question !== 'string' || !question.trim()) {
      throw new BadRequestException('Send "question" as a non-empty string.');
    }
    if (question.length > MAX_QUESTION_LENGTH) {
      throw new BadRequestException(
        `"question" is limited to ${MAX_QUESTION_LENGTH} characters.`,
      );
    }
    return question;
  }
}
