import { z } from 'zod';

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
  .describe('Date as YYYY-MM-DD');

/** Closed set, so the same role is always written the same way and can be checked. */
export const partyRole = z.enum(['client', 'provider', 'intervening', 'other']);

/**
 * Example schema for the structured output work: key data of a service contract.
 * Optional values are nullable (not omitted), as strict structured outputs require.
 */
export const contractClauseSchema = z.object({
  parties: z
    .array(
      z.object({
        name: z
          .string()
          .describe(
            'Legal name as written; when splitting a group, write each name in full',
          ),
        role: partyRole
          .nullable()
          .describe(
            'Role of the party, stated or clearly implied by what each party does. Use other for a clear role that is not client, provider or intervening (for example a partner); null only if you cannot tell',
          ),
      }),
    )
    .describe(
      'One entry per party. If the text names several parties together (for example "the Municipalities of A and B"), list each one separately',
    ),
  subject: z
    .string()
    .describe('What the contract is about, in one short phrase'),
  monthlyValue: z
    .object({
      amount: z
        .number()
        .describe('Number only, with a dot as decimal separator'),
      currency: z.string().describe('ISO 4217 code, for example BRL'),
    })
    .nullable()
    .describe('Monthly amount; null if not stated'),
  startDate: isoDate.nullable().describe('Start date; null if not stated'),
  endDate: isoDate.nullable().describe('End date; null if not stated'),
  taxesWithheld: z
    .array(z.string())
    .describe('Taxes the text says are withheld, for example ["ISS", "IRRF"]'),
});

export type ContractClause = z.infer<typeof contractClauseSchema>;

export function buildClauseExtractionPrompt(text: string): string {
  return [
    'Extract the key data from the contract text below.',
    'Use null for anything the text does not state. Do not guess.',
    'Dates must be formatted as YYYY-MM-DD.',
    '',
    '<contract>',
    text,
    '</contract>',
  ].join('\n');
}
