import { Inject, Injectable } from '@nestjs/common';
import { type Client, requireScope } from '../auth/client.js';
import { AnswerService, REVIEW_NOTE } from '../answer/answer.service.js';
import type { PncpClient } from '../contracts/pncp-client.js';
import { DocumentsService } from '../documents/documents.service.js';
import { ContractExtractor } from '../extraction/contract-extractor.js';
import type { OcrEngine } from '../extraction/pdf-text.js';
import { nfseProblems, readNfse } from '../nfse/nfse-reader.js';
import { RetrievalService } from '../retrieval/retrieval.service.js';
import { ReviewsService, type ReviewView } from '../review/reviews.service.js';
import type { CnpjLookup } from './cnpj-lookup.js';
import {
  downloadPncpContract,
  OCR_ENGINE_FACTORY,
  PNCP_CLIENT,
  readContractPdf,
} from './contract-reading.js';
import { TOOL_SCOPES, type ToolInput } from './tool-definitions.js';
import { ToolError } from './tool-error.js';

export const CNPJ_LOOKUP = Symbol('CNPJ_LOOKUP');
export { OCR_ENGINE_FACTORY, PNCP_CLIENT };

/** Articles at most that lookup_citation returns for one citation text. */
const MAX_ARTICLES = 3;

/**
 * What each tool does, over the services that already exist. The MCP server
 * and the gateway's tool calling both call these methods, so a tool behaves
 * the same wherever it is called from. Each method checks the caller's scope;
 * a `ToolError` is a message for the model, any other error is internal.
 */
@Injectable()
export class TaxCiteTools {
  constructor(
    private readonly retrieval: RetrievalService,
    private readonly answers: AnswerService,
    private readonly extractor: ContractExtractor,
    private readonly documents: DocumentsService,
    @Inject(CNPJ_LOOKUP) private readonly cnpj: CnpjLookup,
    @Inject(PNCP_CLIENT) private readonly pncp: PncpClient,
    @Inject(OCR_ENGINE_FACTORY) private readonly ocr: () => OcrEngine,
    private readonly reviews: ReviewsService,
  ) {}

  async searchLegislation(
    input: ToolInput<'search_legislation'>,
    client: Client | null,
  ) {
    requireScope(client, TOOL_SCOPES.search_legislation);
    const hits = await this.retrieval.search(input.query, input.limit ?? 5);
    return {
      provisions: hits.map((h) => ({
        citation: h.citation,
        norm: h.norm,
        provisionKey: h.provisionKey,
        text: h.content,
      })),
    };
  }

  async lookupCitation(
    input: ToolInput<'lookup_citation'>,
    client: Client | null,
  ) {
    requireScope(client, TOOL_SCOPES.lookup_citation);
    const { hits, citations } = await this.retrieval.retrieve(
      input.citation,
      MAX_ARTICLES,
    );
    if (citations.length === 0) {
      throw new ToolError(
        `No citation found in "${input.citation}". Write it as "art. 173 do CTN" or "art. 11, § 9º, da LC 214/2025"; to search by topic, use search_legislation.`,
      );
    }
    const cited = hits.filter((h) => h.cited);
    const articles =
      cited.length > 0
        ? await this.retrieval.expandToArticles(cited, MAX_ARTICLES)
        : [];
    return {
      citations: citations.map((c) => ({
        citation: c.raw,
        status: c.status,
        norm: c.resolvedNorm,
        ...(c.candidates ? { candidates: c.candidates } : {}),
        ...(c.marker ? { note: c.marker } : {}),
      })),
      articles: articles.map((a) => ({
        citation: a.citation,
        text: a.content,
      })),
    };
  }

  async answerTaxQuestion(
    input: ToolInput<'answer_tax_question'>,
    client: Client | null,
  ) {
    requireScope(client, TOOL_SCOPES.answer_tax_question);
    const r = await this.answers.answer(input.question);
    return {
      status: r.status,
      text: r.text,
      sources: r.sources.map((s) => ({ id: s.id, citation: s.citation })),
      provisions: (r.provisions ?? []).map((p) => p.raw),
      ...(r.candidates ? { candidates: r.candidates } : {}),
      reviewNote: REVIEW_NOTE,
    };
  }

  async extractContract(
    input: ToolInput<'extract_contract'>,
    client: Client | null,
  ) {
    requireScope(client, TOOL_SCOPES.extract_contract);
    if (Boolean(input.documentId) === Boolean(input.pncpId)) {
      throw new ToolError(
        'Give exactly one of documentId (a PDF the user uploaded) or pncpId (a public contract on PNCP).',
      );
    }
    const { bytes, release, source } = input.documentId
      ? await this.openDocument(input.documentId, client, 'contract')
      : await this.downloadFromPncp(input.pncpId!);
    try {
      const {
        pages,
        ocrPages,
        extraction: result,
      } = await readContractPdf(bytes, this.ocr, this.extractor);
      return {
        source,
        pages,
        ocrPages,
        contract: result.data,
        warnings: result.warnings,
        conflicts: result.conflicts,
        cost: result.usage.cost,
      };
    } finally {
      await release();
    }
  }

  async readNfse(input: ToolInput<'read_nfse'>, client: Client | null) {
    requireScope(client, TOOL_SCOPES.read_nfse);
    const { bytes, release } = await this.openDocument(
      input.documentId,
      client,
      'nfse',
    );
    try {
      let nfse;
      try {
        nfse = readNfse(Buffer.from(bytes).toString('utf8'));
      } catch (error) {
        throw new ToolError(
          `Document ${input.documentId} is not an NFS-e of the national standard: ${(error as Error).message}`,
        );
      }
      return { nfse, problems: nfseProblems(nfse) };
    } finally {
      await release();
    }
  }

  async lookupCnpj(input: ToolInput<'lookup_cnpj'>, client: Client | null) {
    requireScope(client, TOOL_SCOPES.lookup_cnpj);
    return this.cnpj.lookup(input.cnpj);
  }

  async startContractReview(
    input: ToolInput<'start_contract_review'>,
    client: Client | null,
  ) {
    requireScope(client, TOOL_SCOPES.start_contract_review);
    const review = await this.reviews.start(input, client);
    return {
      reviewId: review.id,
      stage: review.stage,
      next: 'Read the draft with get_contract_review in a minute or two. A person approves it in TaxCite.',
    };
  }

  async getContractReview(
    input: ToolInput<'get_contract_review'>,
    client: Client | null,
  ) {
    requireScope(client, TOOL_SCOPES.get_contract_review);
    let review: ReviewView;
    try {
      review = await this.reviews.get(input.reviewId, client);
    } catch {
      throw new ToolError(
        `Review ${input.reviewId} was not found with this API key.`,
      );
    }
    const { report, ...rest } = review;
    return {
      ...rest,
      // The Markdown repeats the report's fields.
      report: report ? { ...report, markdown: undefined } : null,
    };
  }

  private async openDocument(
    id: string,
    client: Client | null,
    kind: 'contract' | 'nfse',
  ) {
    if (!client) {
      throw new ToolError(
        'Uploaded documents need an API key. Without one, read a public contract by its pncpId.',
      );
    }
    const opened = await this.documents.open(id, client.keyId, kind);
    return { ...opened, source: { documentId: id } };
  }

  private async downloadFromPncp(controlNumber: string) {
    const pdf = await downloadPncpContract(this.pncp, controlNumber);
    return { ...pdf, release: async () => {} };
  }
}
