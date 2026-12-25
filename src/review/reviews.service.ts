import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { WorkflowClient } from '@nestjs/workflows';
import { randomUUID } from 'node:crypto';
import { type Client, requireScope } from '../auth/client.js';
import { parseControlNumber } from '../contracts/pncp-client.js';
import { DocumentsService } from '../documents/documents.service.js';
import { ToolError } from '../tools/tool-error.js';
import {
  ContractReviewWorkflow,
  REVIEW_DECISION,
} from './contract-review.workflow.js';
import { ReviewRecords, type ReviewRow } from './review-records.service.js';
import { decisionProblems } from './review-report.js';
import {
  REVIEW_LIMITS,
  reviewDecisionSchema,
  type ReviewDraft,
  type ReviewInput,
  type ReviewReport,
} from './review-types.js';

const SWEEP_EVERY_MS = 60 * 60 * 1000;

/** What a caller sees of a review. */
export interface ReviewView {
  id: string;
  stage: ReviewRow['stage'];
  source: ReviewInput['source'];
  createdAt: string;
  updatedAt: string;
  spent: { cost: number; calls: number };
  limits: { maxCost: number; maxCalls: number; maxPoints: number };
  error: string | null;
  draft: ReviewDraft | null;
  report: ReviewReport | null;
}

/**
 * Starts reviews, shows them to whoever started them, and takes the person's
 * decision. A review started with a key is seen only with that key; one
 * started without a key (a public PNCP contract) by whoever has its id.
 * Deciding is an HTTP call by a person, never a tool: an assistant cannot
 * approve its own draft.
 */
@Injectable()
export class ReviewsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReviewsService.name);
  private sweeper?: NodeJS.Timeout;

  constructor(
    private readonly workflows: WorkflowClient,
    private readonly records: ReviewRecords,
    private readonly documents: DocumentsService,
  ) {}

  onModuleInit() {
    this.sweeper = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
    this.sweeper.unref();
  }

  onModuleDestroy() {
    clearInterval(this.sweeper);
  }

  async start(
    source: { documentId?: string; pncpId?: string },
    client: Client | null,
  ): Promise<ReviewView> {
    requireScope(client, 'extract');
    if (Boolean(source.documentId) === Boolean(source.pncpId)) {
      throw new ToolError(
        'Give exactly one of documentId (a PDF the user uploaded) or pncpId (a public contract on PNCP).',
      );
    }
    let input: ReviewInput;
    if (source.pncpId) {
      try {
        parseControlNumber(source.pncpId);
      } catch (error) {
        throw new ToolError((error as Error).message);
      }
      input = {
        source: { pncpId: source.pncpId },
        keyId: client?.keyId ?? null,
      };
    } else {
      if (!client) {
        throw new ToolError(
          'Uploaded documents need an API key. Without one, review a public contract by its pncpId.',
        );
      }
      const doc = (await this.documents.list(client.keyId)).find(
        (d) => d.id === source.documentId,
      );
      if (!doc) {
        throw new ToolError(
          `Document ${source.documentId} was not found. Upload it again (POST /documents) with the same API key.`,
        );
      }
      if (doc.kind !== 'contract') {
        throw new ToolError(
          `Document ${source.documentId} is an NFS-e XML: only contracts are reviewed.`,
        );
      }
      input = { source: { documentId: doc.id }, keyId: client.keyId };
    }
    const id = randomUUID();
    await this.records.create(id, input);
    await this.workflows.start(ContractReviewWorkflow, input, { id });
    return this.view((await this.records.get(id))!);
  }

  async get(id: string, client: Client | null): Promise<ReviewView> {
    const row = await this.owned(id, client);
    if (!['done', 'expired', 'failed'].includes(row.stage)) {
      // A workflow that ended without its last step (a bug, a cancel) shows as failed.
      const status = await this.workflows.getStatus(id).catch(() => null);
      if (
        status &&
        ['failed', 'cancelled', 'compensation_failed'].includes(status.status)
      ) {
        await this.records.fail(
          id,
          status.error?.message ?? `The review ${status.status}.`,
        );
        return this.view((await this.records.get(id))!);
      }
    }
    return this.view(row);
  }

  async list(client: Client | null): Promise<ReviewView[]> {
    if (!client) return [];
    const rows = await this.records.listForKey(client.keyId);
    return rows
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((r) => this.view(r));
  }

  /** The person's decision on every point of the draft. */
  async decide(
    id: string,
    body: unknown,
    client: Client | null,
  ): Promise<ReviewView> {
    const row = await this.owned(id, client);
    const parsed = reviewDecisionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues.map(
          (i) => `${i.path.join('.') || 'body'}: ${i.message}`,
        ),
      );
    }
    if (row.stage !== 'awaiting_review' || !row.draft) {
      throw new ConflictException(
        `This review is ${row.stage.replace('_', ' ')}, not awaiting review.`,
      );
    }
    const problems = decisionProblems(row.draft as ReviewDraft, parsed.data);
    if (problems.length > 0) throw new BadRequestException(problems);
    if (!(await this.records.moveStage(id, 'awaiting_review', 'finishing'))) {
      throw new ConflictException('This review was already decided.');
    }
    await this.workflows.signal(REVIEW_DECISION, parsed.data, { key: id, id });
    return this.view((await this.records.get(id))!);
  }

  /** Deletes finished reviews past their retention, and their workflow history. */
  async sweep(now = new Date()) {
    try {
      const deleted = await this.records.deleteExpired(now);
      await this.workflows.purge({ olderThan: `${REVIEW_LIMITS.keepDays}d` });
      if (deleted.length > 0) {
        this.logger.log(`Deleted ${deleted.length} expired review(s).`);
      }
    } catch (error) {
      this.logger.error(`Review sweep failed: ${(error as Error).message}`);
    }
  }

  private async owned(id: string, client: Client | null): Promise<ReviewRow> {
    const row = await this.records.get(id);
    if (!row || row.apiKeyId !== (client?.keyId ?? null)) {
      throw new NotFoundException(`Review ${id} was not found.`);
    }
    return row;
  }

  private view(row: ReviewRow): ReviewView {
    return {
      id: row.id,
      stage: row.stage,
      source: row.source as ReviewInput['source'],
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      spent: { cost: row.cost, calls: row.calls },
      limits: {
        maxCost: REVIEW_LIMITS.maxCost,
        maxCalls: REVIEW_LIMITS.maxCalls,
        maxPoints: REVIEW_LIMITS.maxPoints,
      },
      error: row.error,
      draft: (row.draft as ReviewDraft | null) ?? null,
      report: (row.report as ReviewReport | null) ?? null,
    };
  }
}
