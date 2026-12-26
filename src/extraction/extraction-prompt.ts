import { z } from 'zod';
import { promptVersion } from '../llm/prompt-version.js';
import type { ContractPart } from './contract-parts.js';
import { contractExtractionSchema } from './contract-schema.js';

/**
 * The extraction prompt. The field descriptions in contract-schema.ts reach the
 * model with the schema; this adds the rules from evals/extraction/README.md
 * that decide the edge cases, so the model and the answer key follow the same
 * rules.
 */
const RULES = `You read a Brazilian public contract for services and fill the JSON schema.

General rule: write what the contract states, not what the law implies. When the contract does not state a value, use null or an empty list, even if the law would give the answer. Never fill a value from outside the text.

The text was taken from a PDF. Pages marked as scanned were read by OCR and may have wrong characters. Copy names, numbers and dates as written; if OCR damaged a value so that you cannot read it with confidence, use null instead of guessing.

Rules by field:
- contractNumber: the number of the contract in its heading or first clause. Not the process, bid (pregão, licitação) or PNCP number.
- signatureDate: the date the parties signed (witnesses do not count). With signatures on different days, the last one. A dated signature wins over a date written in the closing ("Belo Horizonte, 3 de novembro de 2026"), which is used only when no signature is dated.
- parties: the entities bound by the contract: the public body (client), the company (provider), any intervening party. Not the people who sign on their behalf, not witnesses. The name is the one written next to the CNPJ or CPF in the qualification of the parties.
- serviceLocations: municipalities where the contract says the service is performed. Not the seat of a party, not the court (foro).
- totalValue: the total the contract states (valor global, valor total, valor estimado). Null if there is only a unit price.
- monthlyValue: only a monthly value the contract states. Do not divide the total.
- startDate: the first day of the term (vigência) when written as a date. "A partir da assinatura" with the signature date written in the contract: that date. "A partir da publicação": null.
- endDate: the last day of the term when written as a date. Do not compute it from the start date and the months.
- termMonths: the length of the term when stated in months. A term in days or years: null. Not the length of a phase or of the warranty.
- withholdings: each tax the contract says the client withholds from its payments, only when named, and as named (IRPJ is not IRRF). "Retenção dos tributos na forma da lei" names none. A rate only when the contract states it.
- taxClauses: one entry per clause and topic, with the clause or item number as written. Topics:
  withholding: the client withholds taxes from payments (named or "as the law requires");
  price_includes_taxes: the price covers all taxes, charges and contributions;
  simples_nacional: anything about the provider being under Simples Nacional;
  tax_regularity: the provider must prove or keep good standing with the tax authorities;
  invoice: requirements for the invoice (nota fiscal);
  tax_change_rebalance: a change in taxes after the bid allows the price to be revised;
  tax_reform: IBS, CBS, Imposto Seletivo or the tax reform by name.
  Clauses on penalties, guarantees or labour obligations are not tax clauses. A general clause on obligations that mentions taxes in passing is price_includes_taxes only when it says the price covers them.`;

export function buildExtractionPrompt(
  part: ContractPart,
  { index, total }: { index: number; total: number },
): string {
  const scope =
    total === 1
      ? 'The whole contract follows.'
      : `The contract is long, so it is read in ${total} parts. This is part ${index + 1} of ${total} (pages ${part.pages[0]} to ${part.pages[1]}). Fill only what this part states and leave everything else null or empty; the parts are merged afterwards. Write the subject only if this part states it, otherwise an empty string.`;
  return `${RULES}\n\n${scope}\n\n<contract>\n${part.text}\n</contract>`;
}

/** Sent after an answer that broke a check, with the problems found. */
export function buildRepairPrompt(previous: string, problems: string[]) {
  return `Your extraction was:\n${previous}\n\nThese values failed a check:\n${problems.map((p) => `- ${p}`).join('\n')}\n\nRead the contract again and answer with the corrected JSON. A value must be copied from the text: if the text really states it as you wrote it, keep it; if you cannot find it, use null.`;
}

/** The extraction prompt's version: its rules and the schema (whose descriptions are prompt too). */
export const EXTRACTION_PROMPT = promptVersion(
  'extraction',
  buildExtractionPrompt(
    { text: '{contract}', pages: [1, 1] },
    {
      index: 0,
      total: 1,
    },
  ),
  z.toJSONSchema(contractExtractionSchema),
);

/** The correction asked after an extraction that broke a check. */
export const EXTRACTION_REPAIR_PROMPT = promptVersion(
  'extraction-repair',
  EXTRACTION_PROMPT.version,
  buildRepairPrompt('{previous}', ['{problem}']),
);
