import { z } from 'zod';

/**
 * What the model must return. Strict structured outputs need every field
 * present, so optional values are nullable.
 */
export const modelAnswerSchema = z.object({
  status: z
    .enum(['answered', 'refused'])
    .describe(
      'answered only if the sources contain what the question asks; refused otherwise',
    ),
  answer: z
    .string()
    .describe(
      'In Portuguese. When answered: the answer, citing sources inline as [S1], [S2]. When refused: one sentence saying what is missing',
    ),
  sources: z
    .array(z.string())
    .describe('Ids of the sources the answer relies on, e.g. ["S1", "S3"]'),
  provisions: z
    .array(z.string())
    .describe(
      'The provisions that hold the answer, at most 3, at the most specific level the sources show (article, paragraph, item, sub-item), as the law cites them, e.g. ["LC 214/2025, art. 26, IV", "CTN, art. 151, VI"]. Not every provision mentioned in the answer. Empty when refused',
    ),
  refusalReason: z
    .string()
    .nullable()
    .describe('When refused: why the sources do not answer. Otherwise null'),
});

export type ModelAnswer = z.infer<typeof modelAnswerSchema>;
