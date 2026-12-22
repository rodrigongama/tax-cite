import type { ContractExtraction } from './contract-schema.js';
import { isValidTaxId, normalizeTaxId, taxIdDigits } from './tax-id.js';

/**
 * Checks on an extraction that the schema cannot express. The same rules hold
 * for the answer key (answer-key.spec.ts) and for what the model returns, so a
 * model answer that breaks one is wrong for certain, not just different.
 */

const isRealDate = (iso: string) => {
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso);
};

/**
 * Rules within the extraction itself. `whole` is false for one part of a long
 * contract, which may not name both parties.
 */
export function consistencyProblems(
  e: ContractExtraction,
  { whole = true }: { whole?: boolean } = {},
): string[] {
  const found: string[] = [];
  if (whole) {
    const roles = e.parties.map((p) => p.role);
    if (!roles.includes('client')) found.push('no client');
    if (!roles.includes('provider')) found.push('no provider');
    if (e.subject.trim() === '') found.push('no subject');
  }
  for (const p of e.parties) {
    if (p.taxId !== null && !/^[0-9A-Z]+$/.test(p.taxId)) {
      found.push(`${p.name}: taxId must have no punctuation`);
    } else if (p.taxId !== null && !isValidTaxId(p.taxId)) {
      found.push(`${p.name}: ${p.taxId} is not a valid CNPJ or CPF`);
    }
  }
  for (const [field, value] of [
    ['signatureDate', e.signatureDate],
    ['startDate', e.startDate],
    ['endDate', e.endDate],
  ] as const) {
    if (value !== null && !isRealDate(value)) {
      found.push(`${field} ${value} is not a real date`);
    }
  }
  if (e.startDate && e.endDate && e.endDate < e.startDate) {
    found.push('endDate before startDate');
  }
  const taxes = e.withholdings.map((w) => w.tax);
  if (new Set(taxes).size !== taxes.length) found.push('a tax withheld twice');
  for (const w of e.withholdings) {
    if (w.rate !== null && !(w.rate > 0 && w.rate <= 100)) {
      found.push(`${w.tax}: rate ${w.rate} is not a percentage`);
    }
  }
  if (
    e.withholdings.length > 0 &&
    !e.taxClauses.some((t) => t.topic === 'withholding')
  ) {
    found.push('withholdings listed but no withholding clause');
  }
  for (const l of e.serviceLocations) {
    if (!/^[A-Z]{2}$/.test(l.uf)) found.push(`${l.municipality}: uf "${l.uf}"`);
  }
  for (const v of [e.totalValue, e.monthlyValue]) {
    if (v && !(v.amount > 0)) found.push(`value ${v.amount} is not positive`);
  }
  return found;
}

/**
 * Values that must be copied from the text, checked against it: a CNPJ, CPF or
 * contract number that does not appear there was invented or misread. They
 * are compared without punctuation, so "20.622.890/0001-80" matches
 * "20622890000180" (and "12.ABC.345/01DE-35", an alphanumeric CNPJ, matches
 * "12ABC34501DE35").
 */
export function groundingProblems(
  e: ContractExtraction,
  text: string,
): string[] {
  const digits = taxIdDigits(text);
  const chars = normalizeTaxId(text);
  const found: string[] = [];
  for (const p of e.parties) {
    if (p.taxId !== null && !chars.includes(p.taxId)) {
      found.push(`${p.name}: ${p.taxId} does not appear in the text`);
    }
  }
  if (e.contractNumber !== null) {
    const number = taxIdDigits(e.contractNumber);
    if (number.length > 0 && !digits.includes(number)) {
      found.push(
        `contract number "${e.contractNumber}" does not appear in the text`,
      );
    }
  }
  return found;
}
