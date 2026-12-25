import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { NonRetryableStepError } from '@nestjs/workflows';
import { and, eq, lt, sql } from 'drizzle-orm';
import type { Database } from '../db/database.js';
import { contractReview } from '../db/schema.js';
import type { RunLimits, RunSpend } from '../llm/llm-gateway.js';
import {
  REVIEW_LIMITS,
  type ReviewDecision,
  type ReviewDraft,
  type ReviewInput,
  type ReviewReport,
} from './review-types.js';

export type ReviewStage = (typeof contractReview.$inferSelect)['stage'];
export type ReviewRow = typeof contractReview.$inferSelect;

const DAY_MS = 24 * 60 * 60 * 1000;
const REVIEW_WINDOW_DAYS = 14;

/**
 * The review as the API reads it, written by the workflow's steps. A step
 * that finds its review gone (deleted with its key) stops the workflow.
 */
@Injectable()
export class ReviewRecords {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  async create(id: string, input: ReviewInput, now = new Date()) {
    await this.db.insert(contractReview).values({
      id,
      apiKeyId: input.keyId,
      source: input.source,
      stage: 'reading',
      deleteAfter: new Date(
        now.getTime() + (REVIEW_WINDOW_DAYS + REVIEW_LIMITS.keepDays) * DAY_MS,
      ),
    });
  }

  async get(id: string): Promise<ReviewRow | undefined> {
    const [row] = await this.db
      .select()
      .from(contractReview)
      .where(eq(contractReview.id, id));
    return row;
  }

  async listForKey(keyId: string): Promise<ReviewRow[]> {
    return this.db
      .select()
      .from(contractReview)
      .where(eq(contractReview.apiKeyId, keyId));
  }

  async setStage(id: string, stage: ReviewStage) {
    await this.update(id, { stage });
  }

  /** The limits left to this review: what it may still spend on model calls. */
  async limits(id: string): Promise<RunLimits> {
    const row = await this.require(id);
    return {
      runId: id,
      maxCost: Math.max(0, REVIEW_LIMITS.maxCost - row.cost),
      maxCalls: Math.max(0, REVIEW_LIMITS.maxCalls - row.calls),
    };
  }

  async addSpend(id: string, spent: RunSpend) {
    if (spent.calls === 0 && spent.cost === 0) return;
    await this.db
      .update(contractReview)
      .set({
        cost: sql`${contractReview.cost} + ${spent.cost}`,
        calls: sql`${contractReview.calls} + ${spent.calls}`,
        updatedAt: new Date(),
      })
      .where(eq(contractReview.id, id));
  }

  async saveDraft(id: string, draft: ReviewDraft) {
    await this.update(id, { stage: 'awaiting_review', draft });
  }

  async fail(id: string, error: string, now = new Date()) {
    await this.update(id, {
      stage: 'failed',
      error,
      deleteAfter: new Date(now.getTime() + REVIEW_LIMITS.keepDays * DAY_MS),
    });
  }

  async expire(id: string, now = new Date()) {
    await this.update(id, {
      stage: 'expired',
      deleteAfter: new Date(now.getTime() + REVIEW_LIMITS.keepDays * DAY_MS),
    });
  }

  async finish(
    id: string,
    decision: ReviewDecision,
    report: ReviewReport,
    now = new Date(),
  ) {
    await this.update(id, {
      stage: 'done',
      decision,
      report,
      deleteAfter: new Date(now.getTime() + REVIEW_LIMITS.keepDays * DAY_MS),
    });
  }

  /** Moves the stage only from `from`: true when this call moved it. */
  async moveStage(id: string, from: ReviewStage, to: ReviewStage) {
    const rows = await this.db
      .update(contractReview)
      .set({ stage: to, updatedAt: new Date() })
      .where(and(eq(contractReview.id, id), eq(contractReview.stage, from)))
      .returning({ id: contractReview.id });
    return rows.length > 0;
  }

  async deleteExpired(now = new Date()): Promise<string[]> {
    const rows = await this.db
      .delete(contractReview)
      .where(lt(contractReview.deleteAfter, now))
      .returning({ id: contractReview.id });
    return rows.map((r) => r.id);
  }

  async deleteForKey(keyId: string): Promise<string[]> {
    const rows = await this.db
      .delete(contractReview)
      .where(eq(contractReview.apiKeyId, keyId))
      .returning({ id: contractReview.id });
    return rows.map((r) => r.id);
  }

  private async require(id: string): Promise<ReviewRow> {
    const row = await this.get(id);
    if (!row) throw new NonRetryableStepError(`Review ${id} was deleted.`);
    return row;
  }

  private async update(
    id: string,
    values: Partial<typeof contractReview.$inferInsert>,
  ) {
    const rows = await this.db
      .update(contractReview)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(contractReview.id, id))
      .returning({ id: contractReview.id });
    if (rows.length === 0) {
      throw new NonRetryableStepError(`Review ${id} was deleted.`);
    }
  }
}
