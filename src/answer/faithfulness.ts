import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { AnswerResult } from './answer.service.js';

/**
 * Faithfulness: is every claim in an answer backed by the sources the answer
 * cites? A judge model splits the answer into claims and checks each one
 * against the source texts, which the answer eval already saves in its log,
 * so answers are judged without generating them again.
 *
 * It does not check whether the answer is complete or answers the question,
 * nor whether retrieval found the right provision: those are other evals.
 */

export const claimVerdicts = [
  'supported',
  'unsupported',
  'contradicted',
] as const;
export type ClaimVerdict = (typeof claimVerdicts)[number];

export const faithfulnessSchema = z.object({
  claims: z
    .array(
      z.object({
        claim: z
          .string()
          .describe(
            'One statement about the law made by the answer, in its own words',
          ),
        verdict: z
          .enum(claimVerdicts)
          .describe(
            'supported: the sources say it or it follows directly from them; unsupported: the sources do not say it; contradicted: the sources say otherwise',
          ),
        sources: z
          .array(z.string())
          .describe(
            'Ids of the sources that back or contradict it, e.g. ["S1"]; empty when unsupported',
          ),
        evidence: z
          .string()
          .describe(
            'Short passage copied from the source (up to 30 words); empty when unsupported',
          ),
      }),
    )
    .describe('Every statement about the law in the answer, in order'),
});
export type FaithfulnessJudgement = z.infer<typeof faithfulnessSchema>;

export interface JudgedSource {
  id: string;
  citation: string;
  content: string;
}

/** The judge prompt: the question, the sources the answer cites and the answer. */
export function buildFaithfulnessPrompt(
  question: string,
  answer: string,
  sources: JudgedSource[],
): string {
  const blocks = sources
    .map((s) => `[${s.id}] ${s.citation}\n${s.content}`)
    .join('\n\n');
  return [
    'Você avalia a fidelidade de uma resposta de um assistente de direito tributário às fontes que ela cita.',
    '',
    'Regras:',
    '1. Divida a resposta em afirmações sobre a lei: regras, prazos, percentuais, condições, exceções, quem é contribuinte ou responsável. Uma afirmação por item. Ignore cortesias, a repetição da pergunta e avisos genéricos (por exemplo, "consulte um profissional").',
    '2. Para cada afirmação, use SOMENTE o texto das fontes abaixo, nunca o que você sabe da lei:',
    '   - supported: a fonte diz isso, ou decorre diretamente do texto;',
    '   - unsupported: as fontes não dizem isso (mesmo que seja verdade na lei);',
    '   - contradicted: a fonte diz o contrário, ou a afirmação troca um termo que muda o sentido ("pode" por "deve", um prazo, um percentual, um inciso).',
    '3. Uma afirmação condicional ("depende de...", "se...") é supported quando a fonte traz a condição.',
    '4. Aplicar a regra da fonte aos fatos que a pergunta narra é supported (por exemplo: a fonte isenta X, a pergunta diz que o usuário faz X, logo ele está isento). Um conceito, uma definição ou uma regra que não está nas fontes continua unsupported, mesmo que seja óbvio ou verdadeiro.',
    '5. Uma citação errada conta: se a afirmação atribui a regra a um dispositivo que não a contém, marque contradicted.',
    '6. Em evidence, copie um trecho curto da fonte (até 30 palavras).',
    '',
    `Pergunta: ${question}`,
    '',
    'Fontes:',
    blocks,
    '',
    'Resposta a avaliar:',
    answer,
  ].join('\n');
}

export interface FaithfulnessScore {
  /** Share of claims that are supported; 1 when the answer makes no claim. */
  score: number;
  pass: boolean;
  claims: number;
  unsupported: string[];
  contradicted: string[];
}

export function scoreFaithfulness(
  judgement: FaithfulnessJudgement,
): FaithfulnessScore {
  const by = (v: ClaimVerdict) =>
    judgement.claims.filter((c) => c.verdict === v).map((c) => c.claim);
  const unsupported = by('unsupported');
  const contradicted = by('contradicted');
  const total = judgement.claims.length;
  const supported = total - unsupported.length - contradicted.length;
  return {
    score: total === 0 ? 1 : supported / total,
    pass: unsupported.length === 0 && contradicted.length === 0,
    claims: total,
    unsupported,
    contradicted,
  };
}

interface LoggedRun {
  case: { id: string; style: string; question: string };
  result?: AnswerResult | null;
}

export interface FaithfulnessCase {
  description: string;
  vars: {
    id: string;
    style: string;
    question: string;
    answer: string;
    sources: JudgedSource[];
  };
}

/**
 * One case per answered question in an answer-eval log. Refusals and
 * clarifications make no claim about the law, so they are skipped.
 */
export function faithfulnessCases(log: {
  runs: LoggedRun[];
}): FaithfulnessCase[] {
  return log.runs
    .filter(
      (r) => r.result?.status === 'answered' && r.result.sources.length > 0,
    )
    .map((r) => ({
      description: r.case.id,
      vars: {
        id: r.case.id,
        style: r.case.style,
        question: r.case.question,
        answer: r.result!.text,
        sources: r.result!.sources.map((s) => ({
          id: s.id,
          citation: s.citation,
          content: s.content,
        })),
      },
    }));
}

/** The newest answer-eval log in `dir`, by modification time. */
export function latestAnswerLog(dir: string): string {
  const logs = readdirSync(dir)
    .filter((f) => f.startsWith('answer-eval-') && f.endsWith('.json'))
    .map((f) => join(dir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (logs.length === 0) {
    throw new Error(
      `No answer-eval log in ${dir}: run npm run eval:answer first.`,
    );
  }
  return logs[0];
}

export function loadFaithfulnessCases(path: string): FaithfulnessCase[] {
  return faithfulnessCases(JSON.parse(readFileSync(path, 'utf8')));
}
