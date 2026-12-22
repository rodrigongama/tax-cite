import type { ContractExtraction } from './contract-schema.js';
import type { PageText } from './pdf-text.js';

/**
 * Long contracts are read in parts of whole pages, each extracted on its own,
 * and the parts are merged here without a model. A part never splits a page,
 * so a clause number and its text stay together as often as the PDF allows.
 */

export interface ContractPart {
  /** First and last page, counted from 1. */
  pages: [number, number];
  /** The pages' text, each under a "--- página N ---" line (scanned pages say so). */
  text: string;
}

export const pageHeader = (p: Pick<PageText, 'page' | 'method'>) =>
  `--- página ${p.page}${p.method === 'ocr' ? ' (scanned, read by OCR)' : ''} ---`;

const renderPage = (p: PageText) => `${pageHeader(p)}\n${p.text}`;

/**
 * Groups pages into parts of at most `maxChars` characters. A single page
 * longer than that is a part of its own: pages are never cut.
 */
export function splitIntoParts(
  pages: PageText[],
  maxChars: number,
): ContractPart[] {
  const parts: ContractPart[] = [];
  let current: PageText[] = [];
  let size = 0;
  const flush = () => {
    if (current.length === 0) return;
    parts.push({
      pages: [current[0].page, current[current.length - 1].page],
      text: current.map(renderPage).join('\n\n'),
    });
    current = [];
    size = 0;
  };
  for (const page of pages) {
    const length = renderPage(page).length + 2;
    if (current.length > 0 && size + length > maxChars) flush();
    current.push(page);
    size += length;
  }
  flush();
  return parts;
}

/** Two parts gave different values for the same single-valued field. */
export interface MergeConflict {
  field: string;
  /** Every non-null value, in page order, as JSON. */
  values: string[];
  kept: string;
}

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  const seen = new Map<string, T>();
  for (const item of items) {
    const k = key(item);
    if (!seen.has(k)) seen.set(k, item);
  }
  return [...seen.values()];
}

/**
 * Merges the extractions of the parts of one contract, given in page order.
 *
 * - Single values: the first part that states one, except the signature date,
 *   which sits at the end of a contract, so the last part that states one.
 *   When parts disagree, the conflict is reported.
 * - Lists: everything, without repeats. A party is the same party when it has
 *   the same tax id (or, without one, the same name); the entry with a role
 *   wins over one without. A later part often names a party only by its role
 *   ("a CONTRATANTE"), so an entry without a tax id is dropped when another
 *   entry with the same role has one.
 */
export function mergeExtractions(parts: ContractExtraction[]): {
  data: ContractExtraction;
  conflicts: MergeConflict[];
} {
  const conflicts: MergeConflict[] = [];

  function pick<K extends keyof ContractExtraction>(
    field: K,
    from: 'first' | 'last' = 'first',
  ): ContractExtraction[K] {
    const values = parts
      .map((p) => p[field])
      .filter((v) => v !== null && v !== '');
    if (values.length === 0) return (field === 'subject' ? '' : null) as never;
    const kept = from === 'first' ? values[0] : values[values.length - 1];
    const distinct = new Set(values.map((v) => JSON.stringify(v)));
    if (distinct.size > 1 && field !== 'subject') {
      conflicts.push({
        field,
        values: values.map((v) => JSON.stringify(v)),
        kept: JSON.stringify(kept),
      });
    }
    return kept;
  }

  const parties = parts.flatMap((p) => p.parties);
  const partyKey = (p: ContractExtraction['parties'][number]) =>
    p.taxId ?? `name:${normalize(p.name)}`;
  const withRoleFirst = [
    ...parties.filter((p) => p.role !== null),
    ...parties.filter((p) => p.role === null),
  ];
  const rolesWithTaxId = new Set(
    parties.filter((p) => p.taxId !== null).map((p) => p.role),
  );
  const mergedParties = uniqueBy(
    withRoleFirst.filter(
      (p) => p.taxId !== null || p.role === null || !rolesWithTaxId.has(p.role),
    ),
    partyKey,
  );
  // Back to the order in which the contract names them.
  mergedParties.sort(
    (a, b) =>
      parties.findIndex((p) => partyKey(p) === partyKey(a)) -
      parties.findIndex((p) => partyKey(p) === partyKey(b)),
  );

  const withholdings = parts.flatMap((p) => p.withholdings);
  const rated = [
    ...withholdings.filter((w) => w.rate !== null),
    ...withholdings.filter((w) => w.rate === null),
  ];

  return {
    data: {
      contractNumber: pick('contractNumber'),
      signatureDate: pick('signatureDate', 'last'),
      parties: mergedParties,
      subject: pick('subject'),
      serviceLocations: uniqueBy(
        parts.flatMap((p) => p.serviceLocations),
        (l) => `${normalize(l.municipality)}/${l.uf}`,
      ),
      totalValue: pick('totalValue'),
      monthlyValue: pick('monthlyValue'),
      startDate: pick('startDate'),
      endDate: pick('endDate'),
      termMonths: pick('termMonths'),
      withholdings: uniqueBy(rated, (w) => w.tax).sort(
        (a, b) =>
          withholdings.findIndex((w) => w.tax === a.tax) -
          withholdings.findIndex((w) => w.tax === b.tax),
      ),
      taxClauses: uniqueBy(
        parts.flatMap((p) => p.taxClauses),
        (t) => `${t.topic}|${normalize(t.clause ?? '')}`,
      ),
    },
    conflicts,
  };
}
