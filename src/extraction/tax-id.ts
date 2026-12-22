/** Digits only: "12.184.807/0001-00" → "12184807000100". */
export const taxIdDigits = (text: string) => text.replace(/\D/g, '');

/**
 * Letters and digits only, upper case: "12.ABC.345/01DE-35" → "12ABC34501DE35".
 * Since July 2026 a CNPJ may have letters in its first 12 positions (CNPJ
 * alfanumérico); its two check digits are still digits.
 */
export const normalizeTaxId = (text: string) =>
  text.toUpperCase().replace(/[^0-9A-Z]/g, '');

/** Each character is worth its ASCII code minus 48: "0" → 0, "A" → 17. */
function checkDigit(chars: string, weights: number[]): number {
  const sum = weights.reduce(
    (total, w, i) => total + (chars.charCodeAt(i) - 48) * w,
    0,
  );
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
}

/**
 * A CNPJ, numeric or alphanumeric (12 letters or digits, then 2 check
 * digits), whose two check digits are right.
 */
export function isValidCnpj(text: string): boolean {
  const c = normalizeTaxId(text);
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c) || /^(.)\1+$/.test(c)) return false;
  const first = checkDigit(c, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const second = checkDigit(c, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return first === Number(c[12]) && second === Number(c[13]);
}

/** A CPF (11 digits) whose two check digits are right. */
export function isValidCpf(text: string): boolean {
  const d = normalizeTaxId(text);
  if (!/^\d{11}$/.test(d) || /^(\d)\1+$/.test(d)) return false;
  const first = checkDigit(d, [10, 9, 8, 7, 6, 5, 4, 3, 2]);
  const second = checkDigit(d, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  return first === Number(d[9]) && second === Number(d[10]);
}

export const isValidTaxId = (text: string) =>
  isValidCnpj(text) || isValidCpf(text);
