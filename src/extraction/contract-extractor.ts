import { Inject, Injectable } from '@nestjs/common';
import { LlmGateway, type CallRecord } from '../llm/llm-gateway.js';
import {
  mergeExtractions,
  splitIntoParts,
  type ContractPart,
  type MergeConflict,
} from './contract-parts.js';
import {
  contractExtractionSchema,
  type ContractExtraction,
} from './contract-schema.js';
import { instructionWarnings } from '../guardrails/instruction-like.js';
import { consistencyProblems, groundingProblems } from './extraction-checks.js';
import {
  EXTRACTION_PROMPT,
  EXTRACTION_REPAIR_PROMPT,
  buildExtractionPrompt,
  buildRepairPrompt,
} from './extraction-prompt.js';
import type { PageText } from './pdf-text.js';

/** Model that extracts. Override with EXTRACTION_MODEL. */
export const DEFAULT_EXTRACTION_MODEL = 'deepseek-v4-flash';
export const EXTRACTION_MODEL = Symbol('EXTRACTION_MODEL');

/**
 * Longest part sent in one call, in characters (about 45,000 tokens). The
 * longest contract in the corpus has 100,000, so all 30 are read whole; a
 * contract with long annexes is read in parts.
 */
export const DEFAULT_MAX_PART_CHARS = 150_000;

/**
 * Time limit of each extraction call. A whole contract of 104,000 characters
 * (c02) took over 60 s, the gateway's default, as the model reasons for most
 * of its output; 150 s leaves room for a part of up to DEFAULT_MAX_PART_CHARS.
 */
export const EXTRACTION_TIMEOUT_MS = 150_000;

export interface PartReport {
  pages: [number, number];
  /** Calls the gateway needed for a schema-valid object (it retries on invalid JSON). */
  attempts: number;
  /** A check failed and the model was asked once to correct it. */
  repaired: boolean;
  /** Problems found in the first answer. */
  problems: string[];
  /** What was kept for this part, when the contract was read in parts. */
  data?: ContractExtraction;
}

export interface ExtractionUsage {
  calls: number;
  ms: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cost: number;
}

export interface ExtractionResult {
  data: ContractExtraction;
  model: string;
  parts: PartReport[];
  /** Parts that disagreed on a single value; the merge kept one. */
  conflicts: MergeConflict[];
  /** Checks still failing on the final result: review these fields first. */
  warnings: string[];
  usage: ExtractionUsage;
}

/**
 * Reads a service contract into `contractExtractionSchema`. Every value is
 * checked after the model: the schema (with retries, in the gateway), the
 * rules of the answer key and the presence in the text of the numbers that
 * must be copied. A failed check gets one corrective call; what still fails is
 * returned as a warning, never hidden.
 */
@Injectable()
export class ContractExtractor {
  constructor(
    private readonly gateway: LlmGateway,
    @Inject(EXTRACTION_MODEL) private readonly model: string,
  ) {}

  extract(
    pages: PageText[],
    options: { maxPartChars?: number } = {},
  ): Promise<ExtractionResult> {
    return this.gateway.span('extraction', () =>
      this.extractNow(pages, options),
    );
  }

  private async extractNow(
    pages: PageText[],
    { maxPartChars = DEFAULT_MAX_PART_CHARS }: { maxPartChars?: number },
  ): Promise<ExtractionResult> {
    const parts = splitIntoParts(pages, maxPartChars);
    const usage: ExtractionUsage = {
      calls: 0,
      ms: 0,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cost: 0,
    };
    const count = (record: CallRecord, attempts: number) => {
      usage.calls += attempts;
      usage.ms += record.ms;
      usage.inputTokens += record.inputTokens ?? 0;
      usage.outputTokens += record.outputTokens ?? 0;
      usage.reasoningTokens += record.reasoningTokens ?? 0;
      usage.cost += record.cost ?? 0;
    };

    const extracted: ContractExtraction[] = [];
    const reports: PartReport[] = [];
    for (const [index, part] of parts.entries()) {
      const { data, report } = await this.extractPart(
        part,
        index,
        parts.length,
        count,
      );
      extracted.push(data);
      reports.push(report);
    }

    const { data, conflicts } =
      extracted.length === 1
        ? { data: extracted[0], conflicts: [] }
        : mergeExtractions(extracted);
    const fullText = parts.map((p) => p.text).join('\n\n');
    return {
      data,
      model: this.model,
      parts: reports,
      conflicts,
      warnings: [
        ...consistencyProblems(data),
        ...groundingProblems(data, fullText),
        ...instructionWarnings(fullText),
      ],
      usage,
    };
  }

  private async extractPart(
    part: ContractPart,
    index: number,
    total: number,
    count: (record: CallRecord, attempts: number) => void,
  ): Promise<{ data: ContractExtraction; report: PartReport }> {
    const prompt = buildExtractionPrompt(part, { index, total });
    const check = (data: ContractExtraction) => [
      ...consistencyProblems(data, { whole: total === 1 }),
      ...groundingProblems(data, part.text),
    ];

    const first = await this.gateway.generateStructured(
      this.model,
      prompt,
      contractExtractionSchema,
      { prompt: EXTRACTION_PROMPT, timeoutMs: EXTRACTION_TIMEOUT_MS },
    );
    count(first.record, first.attempts);
    const problems = check(first.data);
    const report: PartReport = {
      pages: part.pages,
      attempts: first.attempts,
      repaired: false,
      problems,
    };
    const done = (data: ContractExtraction) => ({
      data,
      report: total > 1 ? { ...report, data } : report,
    });
    if (problems.length === 0) return done(first.data);

    const second = await this.gateway.generateStructured(
      this.model,
      `${prompt}\n\n${buildRepairPrompt(JSON.stringify(first.data), problems)}`,
      contractExtractionSchema,
      { prompt: EXTRACTION_REPAIR_PROMPT, timeoutMs: EXTRACTION_TIMEOUT_MS },
    );
    count(second.record, second.attempts);
    report.repaired = true;
    // The correction is kept only if it fixed something without breaking more.
    const better = check(second.data).length < problems.length;
    return done(better ? second.data : first.data);
  }
}
