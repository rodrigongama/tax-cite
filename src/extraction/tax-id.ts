/** Digits only: "12.184.807/0001-00" → "12184807000100". */
export const taxIdDigits = (text: string) => text.replace(/\D/g, '');

function checkDigit(digits: string, weights: number[]): number {
  const sum = weights.reduce((total, w, i) => total + Number(digits[i]) * w, 0);
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
}

/** A CNPJ (14 digits) whose two check digits are right. */
export function isValidCnpj(text: string): boolean {
  const d = taxIdDigits(text);
  if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
  const first = checkDigit(d, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const second = checkDigit(d, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return first === Number(d[12]) && second === Number(d[13]);
}

/** A CPF (11 digits) whose two check digits are right. */
export function isValidCpf(text: string): boolean {
  const d = taxIdDigits(text);
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  const first = checkDigit(d, [10, 9, 8, 7, 6, 5, 4, 3, 2]);
  const second = checkDigit(d, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  return first === Number(d[9]) && second === Number(d[10]);
}

export const isValidTaxId = (text: string) =>
  isValidCnpj(text) || isValidCpf(text);
