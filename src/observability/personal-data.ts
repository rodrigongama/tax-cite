/**
 * Masks the personal and company identifiers a contract or a question may
 * carry before any text leaves for the trace store: e-mail addresses, CPFs and
 * CNPJs, formatted or not. The CNPJ in force since July 2026 may have letters
 * in its first 12 positions, so those are matched as well. Masking is applied
 * only to traces with public content; private ones never send text at all.
 */
const PATTERNS: [RegExp, string][] = [
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]'],
  // CNPJ: 12.ABC.345/01DE-35 or 12ABC34501DE35 (14 positions, the last two digits).
  [
    /(?<![\w.])[0-9A-Z]{2}\.[0-9A-Z]{3}\.[0-9A-Z]{3}\/[0-9A-Z]{4}-\d{2}(?!\w)/g,
    '[cnpj]',
  ],
  [/(?<!\w)[0-9A-Z]{12}\d{2}(?!\w)/g, '[cnpj]'],
  // CPF: 123.456.789-09 or 12345678909.
  [/(?<![\w.])\d{3}\.\d{3}\.\d{3}-\d{2}(?!\w)/g, '[cpf]'],
  [/(?<!\w)\d{11}(?!\w)/g, '[cpf]'],
];

export function maskPersonalData(text: string): string {
  let masked = text;
  for (const [pattern, label] of PATTERNS) {
    masked = masked.replace(pattern, label);
  }
  return masked;
}

/** Masks every string inside a value (prompt messages, structured answers). */
export function maskDeep(value: unknown): unknown {
  if (typeof value === 'string') return maskPersonalData(value);
  if (Array.isArray(value)) return value.map(maskDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, maskDeep(v)]),
    );
  }
  return value;
}
