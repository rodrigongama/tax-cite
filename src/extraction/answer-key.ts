import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { contractExtractionSchema } from './contract-schema.js';

export const ANSWER_KEY_PATH = 'evals/extraction/contracts.json';

export const answerKeyCaseSchema = z.object({
  /** Id of the contract in data/contracts/sources.json. */
  id: z.string(),
  /** The PDF the case is written from, for the annotator. */
  file: z.string(),
  /** todo: not written yet, the eval skips it. done: written and checked. */
  status: z.enum(['todo', 'done']),
  expected: contractExtractionSchema,
  /** Why a field has the value it has, when the contract is not plain. */
  notes: z.string(),
});
export type AnswerKeyCase = z.infer<typeof answerKeyCaseSchema>;

export const answerKeySchema = z.object({
  description: z.string(),
  cases: z.array(answerKeyCaseSchema),
});
export type AnswerKey = z.infer<typeof answerKeySchema>;

export function readAnswerKey(path = ANSWER_KEY_PATH): AnswerKey {
  return answerKeySchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}
