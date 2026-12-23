import { Inject, Injectable } from '@nestjs/common';
import { type Client, requireScope } from '../auth/client.js';
import { AnswerService, REVIEW_NOTE } from '../answer/answer.service.js';
import { pickContractFile } from '../contracts/contract-sources.js';
import {
  contractPageUrl,
  parseControlNumber,
  type PncpClient,
} from '../contracts/pncp-client.js';
import { DocumentsService } from '../documents/documents.service.js';
import { ContractExtractor } from '../extraction/contract-extractor.js';
import { extractPdfText, type OcrEngine } from '../extraction/pdf-text.js';
import { nfseProblems, readNfse } from '../nfse/nfse-reader.js';
import { RetrievalService } from '../retrieval/retrieval.service.js';
import type { CnpjLookup } from './cnpj-lookup.js';
import { TOOL_SCOPES, type ToolInput } from './tool-definitions.js';
import { ToolError } from './tool-error.js';

export const CNPJ_LOOKUP = Symbol('CNPJ_LOOKUP');
export const PNCP_CLIENT = Symbol('PNCP_CLIENT');
/** Makes an OCR engine per contract; it is closed when the contract is read. */
export const OCR_ENGINE_FACTORY = Symbol('OCR_ENGINE_FACTORY');

/** Articles at most that lookup_citation returns for one citation text. */
const MAX_ARTICLES = 3;

const isPdf = (bytes: Uint8Array) =>
  Buffer.from(bytes.subarray(0, 5)).toString() === '%PDF-';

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
      const engine = this.ocr();
      const pages = await extractPdfText(bytes, engine).finally(() =>
        engine.close(),
      );
      if (pages.every((p) => p.text.trim() === '')) {
        throw new ToolError('No text could be read from this PDF.');
      }
      const result = await this.extractor.extract(pages);
      return {
        source,
        pages: pages.length,
        ocrPages: pages.filter((p) => p.method === 'ocr').length,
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
    try {
      parseControlNumber(controlNumber);
    } catch (error) {
      throw new ToolError((error as Error).message);
    }
    const file = pickContractFile(await this.pncp.listFiles(controlNumber));
    if (!file) {
      throw new ToolError(`Contract ${controlNumber} has no file on PNCP.`);
    }
    const bytes = new Uint8Array(await this.pncp.download(file.url));
    if (!isPdf(bytes)) {
      throw new ToolError(
        `The file of contract ${controlNumber} on PNCP is not a PDF.`,
      );
    }
    return {
      bytes,
      release: async () => {},
      source: { pncpId: controlNumber, url: contractPageUrl(controlNumber) },
    };
  }
}
