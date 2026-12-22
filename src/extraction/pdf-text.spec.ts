import { describe, expect, it, vi } from 'vitest';
import {
  extractPdfText,
  normalizePageText,
  pageMethod,
  type OcrEngine,
} from './pdf-text.js';

/** A PDF with one page per entry: text drawn in Helvetica, or nothing. */
function buildPdf(pages: (string | null)[]): Uint8Array {
  const objects: string[] = [];
  /** Adds an object and returns its number (objects count from 1). */
  const add = (body: string) => objects.push(body);
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(''); // pages, filled in below
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const kids: number[] = [];
  for (const text of pages) {
    const stream = text ? `BT /F1 12 Tf 72 720 Td (${text}) Tj ET` : '';
    const content = add(
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    );
    kids.push(
      add(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`,
      ),
    );
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets
    .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
    .join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

const page = (
  textLength: number,
  imageCoverage = 0,
  invisibleTextLength = 0,
) => ({
  textLength,
  invisibleTextLength,
  imageCoverage,
});

describe('pageMethod', () => {
  it('reads a born-digital page from its text layer', () => {
    expect(pageMethod(page(2400))).toBe('text');
    expect(pageMethod(page(88))).toBe('text'); // a short closing page
  });

  it('keeps the text of a born-digital page on a letterhead image', () => {
    expect(pageMethod(page(1075, 1))).toBe('text');
  });

  it('sends a page without text to OCR', () => {
    expect(pageMethod(page(0, 1))).toBe('ocr');
    expect(pageMethod(page(0, 0.02))).toBe('ocr');
  });

  it('sends a scan with only a signature stamp to OCR', () => {
    expect(pageMethod(page(217, 0.57))).toBe('ocr');
    expect(pageMethod(page(407, 0.61))).toBe('ocr');
  });

  it('reads again a scan that carries an invisible OCR layer', () => {
    expect(pageMethod(page(2735, 1, 2735))).toBe('ocr');
  });
});

describe('normalizePageText', () => {
  it('drops trailing spaces and extra blank lines', () => {
    expect(normalizePageText('  a  \r\nb\t\n\n\n\nc \n')).toBe('a\nb\n\nc');
  });
});

describe('extractPdfText', () => {
  it('uses the text layer where there is one and OCR for the rest', async () => {
    const pdf = buildPdf([
      'CONTRATO DE PRESTACAO DE SERVICOS QUE ENTRE SI CELEBRAM AS PARTES',
      null,
    ]);
    const recognize = vi.fn(async (image: Uint8Array) => {
      // The page reaches OCR as a PNG.
      expect(Array.from(image.subarray(1, 4))).toEqual([0x50, 0x4e, 0x47]);
      return { text: 'Assinatura  \n\n\n\nTestemunhas', confidence: 81.6 };
    });
    const ocr: OcrEngine = { recognize, close: async () => {} };

    const pages = await extractPdfText(pdf, ocr);

    expect(pages).toEqual([
      {
        page: 1,
        method: 'text',
        text: 'CONTRATO DE PRESTACAO DE SERVICOS QUE ENTRE SI CELEBRAM AS PARTES',
        confidence: null,
      },
      {
        page: 2,
        method: 'ocr',
        text: 'Assinatura\n\nTestemunhas',
        confidence: 82,
      },
    ]);
    expect(recognize).toHaveBeenCalledTimes(1);
  });

  it('leaves the caller buffer usable', async () => {
    const pdf = buildPdf([
      'CONTRATO DE PRESTACAO DE SERVICOS QUE ENTRE SI CELEBRAM AS PARTES',
    ]);
    const recognize = vi.fn();
    await extractPdfText(pdf, { recognize, close: async () => {} });
    expect(pdf.byteLength).toBeGreaterThan(0);
    expect(recognize).not.toHaveBeenCalled();
  });
});
