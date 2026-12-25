import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { Authenticate, CurrentUser } from '@nestjs/authentication';
import { Throttle } from '@nestjs/throttler';
import type { Client } from '../auth/client.js';
import { ToolError } from '../tools/tool-error.js';
import { ReviewsService } from './reviews.service.js';

/** Reading a review is a database read; the screen polls it while the review runs. */
const READ_LIMIT = { default: { limit: 60, ttl: 60_000 } };
/** A review answers up to 12 questions: fewer starts than answers. */
const START_LIMIT = { default: { limit: 2, ttl: 60_000 } };

async function asHttp<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ToolError) {
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}

/**
 * Contract reviews with a person in the loop.
 *
 *   POST /reviews { "pncpId": "..." } or { "documentId": "..." }
 *   GET  /reviews/:id                 stage, draft, then report
 *   POST /reviews/:id/decision        { reviewer, decisions: [{ pointId, decision, text? }], note? }
 *   GET  /reviews/:id/report.md       the report as Markdown
 *
 * Open without a key for public PNCP contracts, as the demo is; an uploaded
 * contract needs the key that uploaded it.
 */
@Authenticate({ optional: true })
@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post()
  @Throttle(START_LIMIT)
  start(
    @Body() body: { documentId?: unknown; pncpId?: unknown },
    @CurrentUser() client: Client | null,
  ) {
    const text = (v: unknown) =>
      typeof v === 'string' && v.trim() ? v.trim() : undefined;
    return asHttp(() =>
      this.reviews.start(
        { documentId: text(body?.documentId), pncpId: text(body?.pncpId) },
        client,
      ),
    );
  }

  @Get()
  @Throttle(READ_LIMIT)
  list(@CurrentUser() client: Client | null) {
    return this.reviews.list(client);
  }

  @Get(':id')
  @Throttle(READ_LIMIT)
  get(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() client: Client | null,
  ) {
    return this.reviews.get(id, client);
  }

  @Post(':id/decision')
  decide(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @CurrentUser() client: Client | null,
  ) {
    return this.reviews.decide(id, body, client);
  }

  @Get(':id/report.md')
  @Throttle(READ_LIMIT)
  @Header('Content-Type', 'text/markdown; charset=utf-8')
  async report(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() client: Client | null,
  ) {
    const review = await this.reviews.get(id, client);
    if (!review.report) {
      throw new NotFoundException('This review has no report yet.');
    }
    return review.report.markdown;
  }
}
