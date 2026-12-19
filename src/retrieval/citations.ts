/**
 * Finds the provisions a question cites ("art. 173 do CTN", "arts. 173 e 174",
 * "art. 11, § 9º, da LC 214", "art. 135, inciso III"). Pure regex: free,
 * deterministic and testable. A question that cites nothing gets [], so
 * retrieval behaves exactly as before for it.
 */

export interface Citation {
  /** The words in the question, e.g. "art. 11, § 9º". */
  raw: string;
  /** Norm short name, or null when the question does not say which law. */
  norm: string | null;
  /** Provision key as the parser builds it: "art11§9", "art135-III", "art13§u". */
  key: string;
}

export type NormAliases = ReadonlyArray<readonly [RegExp, string]>;

/** How users name the norms of the corpus. */
export const DEFAULT_NORM_ALIASES: NormAliases = [
  [
    /\bCTN\b|C[óo]digo\s+Tribut[áa]rio\s+Nacional|\bLei\s+(?:n[º°o.]*\s*)?5\.?172\b/gi,
    'CTN',
  ],
  [/\b(?:LC|Lei\s+Complementar)\s*(?:n[º°o.]*\s*)?214\b/gi, 'LC 214/2025'],
  [/\b(?:LC|Lei\s+Complementar)\s*(?:n[º°o.]*\s*)?227\b/gi, 'LC 227/2026'],
];

const ARTICLE =
  /\b(?:arts?\.|artigos?)\s*(\d+(?:\.\d{3})*)\s*(?:º|o\b)?(?:\s*-\s*([A-Z])\b)?((?:\s*(?:,|\be\b)\s*\d+\s*º?(?:-[A-Z]\b)?)*)/gi;
const PARAGRAPH =
  /^\s*,?\s*(?:§\s*(\d+)\s*º?|par[áa]grafo\s+([úu]nico|\d+)\s*º?)/i;
const ITEM = /^\s*,?\s*(?:inciso\s+)?([IVXLC]+)(?![\wº])/;

function normsIn(text: string, aliases: NormAliases) {
  const found: Array<{ norm: string; index: number }> = [];
  for (const [pattern, norm] of aliases) {
    for (const m of text.matchAll(new RegExp(pattern.source, pattern.flags))) {
      found.push({ norm, index: m.index });
    }
  }
  return found.sort((a, b) => a.index - b.index);
}

export function extractCitations(
  question: string,
  aliases: NormAliases = DEFAULT_NORM_ALIASES,
): Citation[] {
  const text = question.replace(/[°ª]/g, 'º').replace(/[–—]/g, '-');
  const norms = normsIn(text, aliases);
  const distinct = [...new Set(norms.map((n) => n.norm))];
  const groups = [...text.matchAll(ARTICLE)];
  const result: Citation[] = [];

  groups.forEach((m, gi) => {
    const start = m.index;
    let end = start + m[0].length;
    const numbers = [
      m[1],
      ...[...m[3].matchAll(/\d+(?:\.\d{3})*/g)].map((x) => x[0]),
    ];
    const suffix = m[2] ? `-${m[2].toUpperCase()}` : '';

    let tail = '';
    if (numbers.length === 1) {
      const p = PARAGRAPH.exec(text.slice(end));
      if (p) {
        tail += p[1] ? `§${p[1]}` : /nico/i.test(p[2]) ? '§u' : `§${p[2]}`;
        end += p[0].length;
      }
      const it = ITEM.exec(text.slice(end));
      if (it) {
        tail += `-${it[1]}`;
        end += it[0].length;
      }
    }

    // The norm named right after the citation, before the next one; else the
    // only norm the question names; else unknown.
    const limit = groups[gi + 1]?.index ?? text.length;
    const after = norms.find(
      (n) => n.index >= end && n.index < Math.min(limit, end + 60),
    );
    const before = [...norms]
      .reverse()
      .find((n) => n.index < start && start - n.index < 40);
    const norm =
      after?.norm ??
      before?.norm ??
      (distinct.length === 1 ? distinct[0] : null);

    const raw = text.slice(start, end).trim();
    for (const [i, n] of numbers.entries()) {
      const key = `art${n.replace(/\./g, '')}${i === 0 ? suffix : ''}${tail}`;
      if (!result.some((c) => c.key === key && c.norm === norm)) {
        result.push({ raw, norm, key });
      }
    }
  });
  return result;
}

const FILLER = new Set(
  'o a os as que qual quais diz dizem fala trata preve prevê sobre de do da dos das e é no na em me explique explica art arts artigo artigos lei'.split(
    ' ',
  ),
);

/** True when the question is little more than the citation ("o que diz o art. 173?"). */
export function onlyCitation(question: string, citations: Citation[]): boolean {
  let rest = question.toLowerCase();
  for (const c of citations) rest = rest.replace(c.raw.toLowerCase(), ' ');
  const words = rest.match(/[a-zà-ú]{2,}/g) ?? [];
  return words.filter((w) => !FILLER.has(w)).length === 0;
}
