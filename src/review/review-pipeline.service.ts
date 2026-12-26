import { Inject, Injectable } from '@nestjs/common';
import { NonRetryableStepError } from '@nestjs/workflows';
import { AnswerService } from '../answer/answer.service.js';
import type { PncpClient } from '../contracts/pncp-client.js';
import { DocumentsService } from '../documents/documents.service.js';
import { ContractExtractor } from '../extraction/contract-extractor.js';
import type { ContractExtraction } from '../extraction/contract-schema.js';
import type { OcrEngine, PageText } from '../extraction/pdf-text.js';
import { RunBudgetExceededError } from '../llm/errors.js';
import {
  LlmGateway,
  type RunLimits,
  type RunSpend,
} from '../llm/llm-gateway.js';
import {
  downloadPncpContract,
  OCR_ENGINE_FACTORY,
  PNCP_CLIENT,
  readContractPdf,
} from '../tools/contract-reading.js';
import { ToolError } from '../tools/tool-error.js';
import {
  buildPlanPrompt,
  planSchema,
  type Plan,
  type PlannedPoint,
  PLAN_PROMPT,
} from './review-points.js';
import type { PointSeed, ReviewInput, ReviewPoint } from './review-types.js';

export const REVIEW_MODEL = Symbol('REVIEW_MODEL');

/** What reading the contract keeps: the extraction, not the text. */
export interface ReadResult {
  pages: number;
  ocrPages: number;
  extraction: ContractExtraction;
  warnings: string[];
}

export interface Spent<T> {
  value: T;
  spent: RunSpend;
}

/** The answer's [S1] markers point at sources listed on the answer screen; a review lists the provisions instead. */
export const withoutMarkers = (text: string) =>
  text
    .replace(/\s*\[S\d+(?:\s*,\s*S\d+)*\]/g, '')
    .replace(/[ \t]+([.,;:])/g, '$1');

const OUT_OF_SCOPE =
  'Fora das normas que o TaxCite consulta (CTN, LC 214/2025 e LC 227/2026): este ponto depende de outra lei e fica para a revisão de quem assina o parecer.';

/**
 * The steps of a contract review, each a plain call: the workflow runs them
 * as durable steps and the end-to-end eval runs them directly, so both
 * measure the same code. Every model call goes through `LlmGateway.withRun`,
 * so it carries the review's id and stops at the review's limits. An error
 * that a retry cannot fix (a document that is gone, a limit reached) is
 * thrown as `NonRetryableStepError`.
 */
@Injectable()
export class ReviewPipeline {
  constructor(
    private readonly gateway: LlmGateway,
    private readonly extractor: ContractExtractor,
    private readonly answers: AnswerService,
    private readonly documents: DocumentsService,
    @Inject(PNCP_CLIENT) private readonly pncp: PncpClient,
    @Inject(OCR_ENGINE_FACTORY) private readonly ocr: () => OcrEngine,
    @Inject(REVIEW_MODEL) private readonly model: string,
  ) {}

  /** Reads the contract. An uploaded document is not deleted here: see `releaseDocument`. */
  async readContract(
    input: ReviewInput,
    limits: RunLimits,
  ): Promise<Spent<ReadResult>> {
    return this.run(limits, async () => {
      const bytes = await this.contractBytes(input);
      const read = await readContractPdf(bytes, this.ocr, this.extractor);
      return {
        pages: read.pages,
        ocrPages: read.ocrPages,
        extraction: read.extraction.data,
        warnings: read.extraction.warnings,
      };
    });
  }

  /** Text of a contract already on disk (the eval), then the extraction. */
  async extractText(
    pages: PageText[],
    limits: RunLimits,
  ): Promise<Spent<ReadResult>> {
    return this.run(limits, async () => {
      const result = await this.extractor.extract(pages);
      return {
        pages: pages.length,
        ocrPages: pages.filter((p) => p.method === 'ocr').length,
        extraction: result.data,
        warnings: result.warnings,
      };
    });
  }

  /**
   * Deletes an uploaded document kept "until read", once the review has read
   * it (or has given up). Kept for a retention period, it stays.
   */
  async releaseDocument(input: ReviewInput): Promise<void> {
    if (!('documentId' in input.source) || !input.keyId) return;
    try {
      const { release } = await this.documents.open(
        input.source.documentId,
        input.keyId,
        'contract',
      );
      await release();
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      // Already gone.
    }
  }

  /** One question per point, from the extracted fields (never the contract text). */
  async plan(
    extraction: ContractExtraction,
    seeds: PointSeed[],
    limits: RunLimits,
  ): Promise<Spent<Plan>> {
    return this.run(limits, async () => {
      const { data } = await this.gateway.generateStructured(
        this.model,
        buildPlanPrompt(extraction, seeds),
        planSchema,
        { maxAttempts: 2, prompt: PLAN_PROMPT },
      );
      return data;
    });
  }

  /** Answers one point with the same service as every other answer: cited, or refused. */
  async answerPoint(
    point: PlannedPoint,
    limits: RunLimits,
  ): Promise<Spent<ReviewPoint>> {
    const base = {
      id: point.id,
      topic: point.topic,
      ...(point.tax ? { tax: point.tax } : {}),
      basis: point.basis,
      question: point.question,
    };
    if (!point.question) {
      return {
        value: {
          ...base,
          status: 'out_of_scope',
          text: OUT_OF_SCOPE,
          provisions: [],
          provisionKeys: [],
          sources: [],
        },
        spent: { cost: 0, calls: 0 },
      };
    }
    const question = point.question;
    return this.run(limits, async () => {
      const answer = await this.answers.answer(question);
      const provisions = answer.provisions ?? [];
      return {
        ...base,
        status: answer.status,
        text: withoutMarkers(answer.text),
        provisions: provisions.map((p) => p.raw),
        provisionKeys: provisions.map((p) => `${p.norm}:${p.key}`),
        sources: answer.sources.map((s) => s.citation),
      };
    });
  }

  private async contractBytes(input: ReviewInput): Promise<Uint8Array> {
    if ('pncpId' in input.source) {
      return (await downloadPncpContract(this.pncp, input.source.pncpId)).bytes;
    }
    if (!input.keyId) {
      throw new ToolError('Uploaded documents need an API key.');
    }
    const { bytes } = await this.documents.open(
      input.source.documentId,
      input.keyId,
      'contract',
    );
    return bytes;
  }

  private async run<T>(
    limits: RunLimits,
    fn: () => Promise<T>,
  ): Promise<Spent<T>> {
    try {
      return await this.gateway.withRun(limits, fn);
    } catch (error) {
      if (
        error instanceof ToolError ||
        error instanceof RunBudgetExceededError
      ) {
        const stop = new NonRetryableStepError(error.message);
        Object.assign(stop, {
          spent: (error as { spent?: RunSpend }).spent,
          budget: error instanceof RunBudgetExceededError ? error.limit : null,
        });
        throw stop;
      }
      throw error;
    }
  }
}
