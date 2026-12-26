import { createHash } from 'node:crypto';

/**
 * Which prompt a call used: its name and a hash of its fixed text. The prompts
 * live in the code, so git holds every version; the hash changes whenever the
 * instructions or the schema sent with them change, and it travels with each
 * call to the log and the trace, so two versions can be told apart and
 * compared by running the same eval.
 */
export type PromptVersion = { name: string; version: string };

/**
 * Hashes the parts that make up a prompt's fixed text: the template rendered
 * with placeholders, and the JSON schema when the model receives one.
 */
export function promptVersion(
  name: string,
  ...parts: unknown[]
): PromptVersion {
  const hash = createHash('sha256');
  for (const part of parts) {
    hash.update(typeof part === 'string' ? part : JSON.stringify(part));
    hash.update('\0');
  }
  return { name, version: hash.digest('hex').slice(0, 8) };
}

/** `answer@1a2b3c4d`, as the log and the eval outputs write it. */
export const promptLabel = (prompt: PromptVersion) =>
  `${prompt.name}@${prompt.version}`;
