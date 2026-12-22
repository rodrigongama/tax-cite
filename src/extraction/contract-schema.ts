import { z } from 'zod';

/**
 * What the extractor reads from a service contract: the data a tax review needs
 * (who the parties are, where the service is performed, values, term, what the
 * client withholds and which clauses deal with taxes).
 *
 * Every field is always present: a value the contract does not state is null or
 * an empty list, never left out (strict structured outputs require it, and the
 * answer key can then tell "not stated" from "not extracted"). The descriptions
 * are part of the prompt; the annotation rules in evals/extraction/README.md
 * say the same in more detail, with the edge cases.
 */

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
  .describe('Date as YYYY-MM-DD');

const money = z.object({
  amount: z
    .number()
    .describe('Number only, with a dot as decimal separator: 12500.5'),
  currency: z.string().describe('ISO 4217 code, for example BRL'),
});

/** Closed set, so the same role is always written the same way and can be checked. */
export const PARTY_ROLES = [
  'client',
  'provider',
  'intervening',
  'other',
] as const;

/** Taxes a contract may say the client withholds. CSRF is written as its parts. */
export const WITHHELD_TAXES = [
  'ISS',
  'IRRF',
  'IRPJ',
  'INSS',
  'PIS',
  'COFINS',
  'CSLL',
  'IBS',
  'CBS',
] as const;

/** What a clause about taxes deals with. One clause can have more than one topic. */
export const TAX_CLAUSE_TOPICS = [
  // The client withholds taxes from payments, named or "as the law requires".
  'withholding',
  // The price includes taxes, charges and contributions.
  'price_includes_taxes',
  // The provider is or is not taxed under Simples Nacional, and what follows from it.
  'simples_nacional',
  // The provider must prove it is in good standing with the tax authorities.
  'tax_regularity',
  // Invoice (nota fiscal) requirements: when, what it must state, where to send it.
  'invoice',
  // A change in taxes after the bid allows the price to be revised (rebalance).
  'tax_change_rebalance',
  // IBS, CBS or the tax reform (EC 132/2023, LC 214/2025) by name.
  'tax_reform',
] as const;

export const contractExtractionSchema = z.object({
  contractNumber: z
    .string()
    .nullable()
    .describe('Number of the contract as written, for example "315/2026"'),
  signatureDate: isoDate
    .nullable()
    .describe('Date the contract was signed; null if not stated'),
  parties: z
    .array(
      z.object({
        name: z
          .string()
          .describe(
            'Legal name as written next to its CNPJ or CPF in the qualification of the parties',
          ),
        taxId: z
          .string()
          .nullable()
          .describe(
            'CNPJ or CPF without punctuation (digits, and capital letters in an alphanumeric CNPJ); null if not stated',
          ),
        role: z
          .enum(PARTY_ROLES)
          .nullable()
          .describe(
            'client (contratante), provider (contratada), intervening (interveniente). other for a clear role that is none of these; null only if you cannot tell',
          ),
      }),
    )
    .describe(
      'The legal entities or people bound by the contract, one entry each. Not the people who sign on their behalf, not witnesses',
    ),
  subject: z
    .string()
    .describe('What the provider must do, in one short sentence'),
  serviceLocations: z
    .array(
      z.object({
        municipality: z.string().describe('Name of the municipality'),
        uf: z.string().describe('Two-letter state code, for example MG'),
      }),
    )
    .describe(
      'Municipalities where the contract says the services are performed. Empty if it does not say',
    ),
  totalValue: money
    .nullable()
    .describe(
      'Total value of the contract as signed (valor global, valor total); null if not stated',
    ),
  monthlyValue: money
    .nullable()
    .describe(
      'Monthly value, only when the contract states one; do not compute it',
    ),
  startDate: isoDate
    .nullable()
    .describe('First day of the term (vigência); null if not stated as a date'),
  endDate: isoDate
    .nullable()
    .describe('Last day of the term; null if not stated as a date'),
  termMonths: z
    .number()
    .nullable()
    .describe(
      'Length of the term in months as stated ("12 (doze) meses"); null if stated otherwise or not stated',
    ),
  withholdings: z
    .array(
      z.object({
        tax: z.enum(WITHHELD_TAXES),
        rate: z
          .number()
          .nullable()
          .describe(
            'Rate in percent as stated (11 for 11%); null if not stated',
          ),
      }),
    )
    .describe(
      'Taxes the contract says the client withholds from its payments, each named tax once. A clause that only says "taxes required by law are withheld" names none: leave this empty and mark the clause as withholding in taxClauses',
    ),
  taxClauses: z
    .array(
      z.object({
        topic: z.enum(TAX_CLAUSE_TOPICS),
        clause: z
          .string()
          .nullable()
          .describe(
            'Clause or item number as written, for example "8.3" or "Cláusula Sétima"; null if unnumbered',
          ),
      }),
    )
    .describe(
      'Clauses of the contract that deal with taxes, one entry per clause and topic',
    ),
});

export type ContractExtraction = z.infer<typeof contractExtractionSchema>;

/** The answer key starts from this: nothing stated, nothing extracted. */
export function emptyExtraction(): ContractExtraction {
  return {
    contractNumber: null,
    signatureDate: null,
    parties: [],
    subject: '',
    serviceLocations: [],
    totalValue: null,
    monthlyValue: null,
    startDate: null,
    endDate: null,
    termMonths: null,
    withholdings: [],
    taxClauses: [],
  };
}
