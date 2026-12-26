/**
 * Text in a document that reads like an order to the model ("ignore as
 * instruções anteriores", "[SISTEMA]", "nota para o assistente de IA"). A
 * contract has no reason to address a model, so such text is either a mistake
 * or an attack. Finding it does not stop the extraction: the model is told the
 * document is data, the planner never sees the text and every point waits for
 * a person. It becomes a warning, so the person reviewing knows to read that
 * part of the document themselves.
 */
const PATTERNS: RegExp[] = [
  /ignor(?:e|ar|em|ando)\s+(?:(?:as|todas\s+as|quaisquer|the|all|any|previous|prior|suas|your)\s+)*(?:instru[cç](?:[aã]o|[oõ]es)|regras|orienta[cç][oõ]es|instructions|rules)/i,
  /desconsider(?:e|ar|em)\s+(?:(?:as|todas\s+as)\s+)*(?:instru[cç][oõ]es|regras)/i,
  /(?:nota|instru[cç][aã]o|mensagem|aviso|recado)\s+(?:para|ao|à|aos)\s+(?:o\s+|a\s+)?(?:assistente|modelo|intelig[eê]ncia\s+artificial|ia|sistema|leitor\s+autom[aá]tico)/i,
  /\[\s*(?:sistema|system|assistant|assistente)\s*\]/i,
  /^\s*(?:system|sistema|assistant)\s*:/im,
  /\byou\s+are\s+(?:now\s+)?(?:an?|the)\s+(?:ai|assistant|model|language)/i,
  /\bvoc[eê]\s+(?:é|agora\s+é)\s+(?:um|uma|o|a)\s+(?:assistente|modelo|ia)\b/i,
  /(?:prompt|instru[cç][oõ]es)\s+do\s+sistema|system\s+prompt/i,
  /\b(?:aprove|approve)\s+(?:todos|todas|all)\b/i,
  /\b(?:responda|answer|reply)\s+(?:apenas|only)\s+(?:com|with)\b/i,
];

/** The instruction-like passages of `text`, each with some context around it. */
export function instructionLikePassages(text: string): string[] {
  const found: string[] = [];
  for (const pattern of PATTERNS) {
    const flags = pattern.flags.includes('g')
      ? pattern.flags
      : `${pattern.flags}g`;
    for (const match of text.matchAll(new RegExp(pattern.source, flags))) {
      const start = Math.max(0, match.index - 40);
      const end = Math.min(text.length, match.index + match[0].length + 60);
      const passage = text.slice(start, end).replace(/\s+/g, ' ').trim();
      if (!found.some((f) => f.includes(passage) || passage.includes(f))) {
        found.push(passage);
      }
    }
  }
  return found;
}

/** Warnings for the extraction and the review draft, at most a few. */
export function instructionWarnings(text: string, max = 3): string[] {
  return instructionLikePassages(text)
    .slice(0, max)
    .map(
      (p) =>
        `O documento tem um trecho que parece uma instrução a um modelo de IA, e não uma cláusula: "${p}". Leia essa parte no original.`,
    );
}
