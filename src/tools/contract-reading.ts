import { Module } from '@nestjs/common';
import { pickContractFile } from '../contracts/contract-sources.js';
import {
  contractPageUrl,
  createPncpClient,
  parseControlNumber,
  type PncpClient,
} from '../contracts/pncp-client.js';
import type {
  ContractExtractor,
  ExtractionResult,
} from '../extraction/contract-extractor.js';
import {
  createOcrEngine,
  extractPdfText,
  PdfTooLongError,
  type OcrEngine,
} from '../extraction/pdf-text.js';
import { ToolError } from './tool-error.js';

export const PNCP_CLIENT = Symbol('PNCP_CLIENT');
/** Makes an OCR engine per contract; it is closed when the contract is read. */
export const OCR_ENGINE_FACTORY = Symbol('OCR_ENGINE_FACTORY');

export const isPdf = (bytes: Uint8Array) =>
  Buffer.from(bytes.subarray(0, 5)).toString() === '%PDF-';

/** The PDF of a public contract on PNCP, by its control number. */
export async function downloadPncpContract(
  pncp: PncpClient,
  controlNumber: string,
) {
  try {
    parseControlNumber(controlNumber);
  } catch (error) {
    throw new ToolError((error as Error).message);
  }
  const file = pickContractFile(await pncp.listFiles(controlNumber));
  if (!file) {
    throw new ToolError(`Contract ${controlNumber} has no file on PNCP.`);
  }
  const bytes = new Uint8Array(await pncp.download(file.url));
  if (!isPdf(bytes)) {
    throw new ToolError(
      `The file of contract ${controlNumber} on PNCP is not a PDF.`,
    );
  }
  return {
    bytes,
    source: { pncpId: controlNumber, url: contractPageUrl(controlNumber) },
  };
}

export interface ReadContract {
  pages: number;
  ocrPages: number;
  extraction: ExtractionResult;
}

/** Text of the PDF (OCR where a page is an image), then the extraction. */
export async function readContractPdf(
  bytes: Uint8Array,
  ocr: () => OcrEngine,
  extractor: ContractExtractor,
): Promise<ReadContract> {
  const engine = ocr();
  const pages = await extractPdfText(bytes, engine)
    .catch((error: unknown) => {
      if (error instanceof PdfTooLongError) throw new ToolError(error.message);
      throw error;
    })
    .finally(() => engine.close());
  if (pages.every((p) => p.text.trim() === '')) {
    throw new ToolError('No text could be read from this PDF.');
  }
  return {
    pages: pages.length,
    ocrPages: pages.filter((p) => p.method === 'ocr').length,
    extraction: await extractor.extract(pages),
  };
}

/** The PNCP client and the OCR engine, shared by the tools and the reviews. */
@Module({
  providers: [
    // A request waits on it, so fewer retries than the corpus CLI.
    {
      provide: PNCP_CLIENT,
      useFactory: () => createPncpClient({ maxRetries: 2, retryDelayMs: 1000 }),
    },
    { provide: OCR_ENGINE_FACTORY, useValue: createOcrEngine },
  ],
  exports: [PNCP_CLIENT, OCR_ENGINE_FACTORY],
})
export class ContractReadingModule {}
