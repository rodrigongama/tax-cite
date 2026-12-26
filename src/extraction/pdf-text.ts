import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractText,
  getDocumentProxy,
  inspectPages,
  renderPageAsImage,
} from 'unpdf';

/**
 * Reads the text of a PDF page by page. A born-digital page gives its text
 * layer, which is exact and instant. A page that is a picture of paper goes
 * through OCR, run locally (tesseract.js), so documents are never sent to an
 * outside service to be read.
 *
 * Scans that already carry another tool's OCR layer are read again: that
 * layer is invisible text, and in the corpus it was much worse than ours
 * (c23: "Estaío [e *Lato Çrosso do Su[" for "Estado de Mato Grosso do Sul").
 */

/** What decides, for one page, between the text layer and OCR. */
export interface PageInspection {
  /** Characters of text, whitespace excluded. */
  textLength: number;
  /** Of those, characters that paint nothing (an OCR layer under a scan). */
  invisibleTextLength: number;
  /** Fraction of the page covered by images, 0 to 1. */
  imageCoverage: number;
}

// Thresholds measured on the 30 contracts in data/contracts:
// - a page with no text worth the name (c25, c26, c27, c28, c30) is a scan;
// - a scan can carry a visible signature stamp of 217 (c29) or 407 (c30)
//   characters; born-digital pages on a full-page letterhead image have at
//   least 1,075 (c19), so 600 separates them;
// - the scans in c29 cover 57% to 62% of the page, letterheads 99% or more.
export const EMPTY_PAGE_MAX_TEXT = 50;
export const SCAN_MIN_IMAGE_COVERAGE = 0.5;
export const SCAN_MAX_VISIBLE_TEXT = 600;

/** Render scale for OCR: 3 gave 1 to 4 points more confidence than 2 on the scans. */
export const OCR_RENDER_SCALE = 3;

export type PageMethod = 'text' | 'ocr';

export function pageMethod(page: PageInspection): PageMethod {
  const visible = page.textLength - page.invisibleTextLength;
  if (page.textLength < EMPTY_PAGE_MAX_TEXT) return 'ocr';
  if (page.invisibleTextLength >= page.textLength / 2) return 'ocr';
  if (
    page.imageCoverage >= SCAN_MIN_IMAGE_COVERAGE &&
    visible < SCAN_MAX_VISIBLE_TEXT
  ) {
    return 'ocr';
  }
  return 'text';
}

export interface PageText {
  page: number;
  method: PageMethod;
  text: string;
  /** Mean word confidence from OCR, 0 to 100; null for the text layer. */
  confidence: number | null;
}

export interface OcrEngine {
  recognize(image: Uint8Array): Promise<{ text: string; confidence: number }>;
  close(): Promise<void>;
}

/** Trailing spaces off, runs of blank lines down to one. */
export function normalizePageText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The most pages a contract may have. The longest in the corpus has 43; past
 * this a file is not a contract to review, and every scanned page costs local
 * OCR time and model tokens.
 */
export const MAX_PDF_PAGES = 150;

export class PdfTooLongError extends Error {
  constructor(readonly pages: number) {
    super(`The PDF has ${pages} pages; at most ${MAX_PDF_PAGES} are read.`);
  }
}

export async function extractPdfText(
  bytes: Uint8Array,
  ocr: OcrEngine,
  maxPages = MAX_PDF_PAGES,
): Promise<PageText[]> {
  // PDF.js takes ownership of the buffer it is given, so it gets a copy.
  const pdf = await getDocumentProxy(bytes.slice(), { verbosity: 0 });
  try {
    // Checked before any page is read, so a long file costs nothing.
    if (pdf.numPages > maxPages) throw new PdfTooLongError(pdf.numPages);
    const { pages } = await inspectPages(pdf);
    const { text } = await extractText(pdf, { mergePages: false });
    const result: PageText[] = [];
    for (const [index, inspection] of pages.entries()) {
      const page = index + 1;
      if (pageMethod(inspection) === 'text') {
        result.push({
          page,
          method: 'text',
          text: normalizePageText(text[index] ?? ''),
          confidence: null,
        });
        continue;
      }
      const image = await renderPageAsImage(pdf, page, {
        canvasImport: () => import('@napi-rs/canvas'),
        scale: OCR_RENDER_SCALE,
      });
      const read = await ocr.recognize(image);
      result.push({
        page,
        method: 'ocr',
        text: normalizePageText(read.text),
        confidence: Math.round(read.confidence),
      });
    }
    return result;
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/** Portuguese model shipped as an npm package, so OCR needs no download at run time. */
function portugueseModelPath(): string {
  const pkg = fileURLToPath(
    import.meta.resolve('@tesseract.js-data/por/package.json'),
  );
  return join(dirname(pkg), '4.0.0_best_int');
}

/**
 * A local OCR engine for Portuguese. The worker starts on the first page that
 * needs it, so a born-digital document never loads the model.
 */
export function createOcrEngine(): OcrEngine {
  let worker: Promise<import('tesseract.js').Worker> | null = null;
  const start = async () => {
    const { createWorker } = await import('tesseract.js');
    return createWorker('por', 1, {
      langPath: portugueseModelPath(),
      cacheMethod: 'none',
    });
  };
  return {
    async recognize(image) {
      worker ??= start();
      const { data } = await (await worker).recognize(Buffer.from(image));
      return { text: data.text, confidence: data.confidence };
    },
    async close() {
      if (worker) await (await worker).terminate();
      worker = null;
    },
  };
}
