import { Injectable } from '@nestjs/common';
import {
  StepFailedError,
  Workflow,
  WorkflowSignal,
  type WorkflowContext,
} from '@nestjs/workflows';
import type { RunSpend } from '../llm/llm-gateway.js';
import { ReviewPipeline, type Spent } from './review-pipeline.service.js';
import { ReviewRecords } from './review-records.service.js';
import {
  applyPlan,
  seedPoints,
  unansweredPoint,
  type Plan,
} from './review-points.js';
import { buildReport, contractSummary } from './review-report.js';
import {
  REVIEW_LIMITS,
  type ReviewDecision,
  type ReviewDraft,
  type ReviewInput,
  type ReviewPoint,
} from './review-types.js';

export const REVIEW_WORKFLOW = 'contract-review';

/** Sent once per review, by the person who reviewed the draft. */
export const REVIEW_DECISION = new WorkflowSignal<ReviewDecision>(
  'contract-review.decision',
);

export type ReviewOutcome = 'done' | 'expired' | 'failed';

/** Why a step stopped, for the record and the reviewer. */
function failure(error: unknown): string {
  if (error instanceof StepFailedError) return error.cause.message;
  return error instanceof Error ? error.message : String(error);
}

/** Which limit stopped a step, read from its error. */
export function limitOf(error: unknown): 'cost' | 'calls' | null {
  const message = failure(error);
  if (/reached its cost limit/.test(message)) return 'cost';
  if (/reached its limit of \d+ model calls/.test(message)) return 'calls';
  return null;
}

/**
 * Contract review with a person in the loop: read the contract, find its tax
 * points, answer each one (cited, or refused), then wait, durably, for the
 * person's decision, and write the report from what they approved. A fixed
 * workflow: the model only writes the questions and the answers, inside the
 * review's limits. Each step records its stage and spend in `contract_review`
 * itself, so the API sees progress and the limits count failed attempts too.
 */
@Workflow(REVIEW_WORKFLOW, { concurrency: { limit: 4 } })
@Injectable()
export class ContractReviewWorkflow {
  constructor(
    private readonly pipeline: ReviewPipeline,
    private readonly records: ReviewRecords,
  ) {}

  async run(ctx: WorkflowContext, input: ReviewInput): Promise<ReviewOutcome> {
    const id = ctx.workflowId;

    let read;
    try {
      read = await ctx.step(
        'read-contract',
        () =>
          this.spend(id, async () =>
            this.pipeline.readContract(input, await this.records.limits(id)),
          ),
        { timeout: REVIEW_LIMITS.readTimeout, retry: 3 },
      );
    } catch (error) {
      await ctx.step('release-document', () =>
        this.pipeline.releaseDocument(input),
      );
      await ctx.step('record-failure', () =>
        this.records.fail(
          id,
          `The contract could not be read: ${failure(error)}`,
        ),
      );
      return 'failed';
    }
    await ctx.step('release-document', () =>
      this.pipeline.releaseDocument(input),
    );

    const seeds = seedPoints(read.extraction);
    let plan: Plan | null = null;
    if (seeds.length > 0) {
      try {
        plan = await ctx.step(
          'plan-points',
          async () => {
            await this.records.setStage(id, 'planning');
            return this.spend(id, async () =>
              this.pipeline.plan(
                read.extraction,
                seeds,
                await this.records.limits(id),
              ),
            );
          },
          { timeout: REVIEW_LIMITS.planTimeout, retry: 2 },
        );
      } catch {
        // The default questions are asked instead.
      }
    }
    const { points: planned, dropped } = applyPlan(seeds, plan);

    const points: ReviewPoint[] = [];
    let limitReached: 'cost' | 'calls' | null = null;
    for (const point of planned) {
      if (limitReached) {
        points.push(unansweredPoint(point, 'skipped'));
        continue;
      }
      try {
        points.push(
          (await ctx.step(
            `answer:${point.id}`,
            async () => {
              await this.records.setStage(id, 'answering');
              return this.spend(id, async () =>
                this.pipeline.answerPoint(point, await this.records.limits(id)),
              );
            },
            { timeout: REVIEW_LIMITS.answerTimeout, retry: 2 },
          )) as ReviewPoint,
        );
      } catch (error) {
        limitReached = limitOf(error);
        points.push(
          unansweredPoint(point, limitReached ? 'skipped' : 'failed'),
        );
      }
    }

    await ctx.step('save-draft', async () => {
      const row = await this.records.get(id);
      const draft: ReviewDraft = {
        contract: contractSummary(read.extraction),
        pages: read.pages,
        ocrPages: read.ocrPages,
        warnings: read.warnings,
        points,
        droppedPoints: dropped,
        plannerFailed: seeds.length > 0 && plan === null,
        limitReached,
        spent: { cost: row?.cost ?? 0, calls: row?.calls ?? 0 },
      };
      await this.records.saveDraft(id, draft);
      return draft;
    });

    const decision = await ctx.waitForSignal('decision', REVIEW_DECISION, {
      key: id,
      timeout: REVIEW_LIMITS.reviewWindow,
    });
    if (decision === null) {
      await ctx.step('expire', () => this.records.expire(id));
      return 'expired';
    }

    const reviewedAt = new Date(ctx.now()).toISOString();
    await ctx.step('write-report', async () => {
      const row = await this.records.get(id);
      const draft = row?.draft as ReviewDraft;
      const report = buildReport(draft, decision as ReviewDecision, reviewedAt);
      await this.records.finish(id, decision as ReviewDecision, report);
    });
    return 'done';
  }

  /** Records what a step spent, also when it failed, and returns its value. */
  private async spend<T>(id: string, fn: () => Promise<Spent<T>>): Promise<T> {
    try {
      const { value, spent } = await fn();
      await this.records.addSpend(id, spent);
      return value;
    } catch (error) {
      const spent = (error as { spent?: RunSpend }).spent;
      if (spent) await this.records.addSpend(id, spent);
      throw error;
    }
  }
}
