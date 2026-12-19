import { normalizeSpace, type SourceParagraph } from './source-text.js';

export type ProvisionKind =
  'artigo' | 'paragrafo' | 'paragrafo_unico' | 'inciso' | 'alinea' | 'item';

export type ParsedStatus = 'vigente' | 'revogado' | 'vetado';

/** A norm cited by an amendment note, e.g. "Lei Complementar nº 227, de 2026". */
export interface NormRef {
  kind: string;
  number: string;
  year: number;
}

export interface ParsedProvision {
  kind: ProvisionKind;
  /** "art. 12", "§ 3º", "parágrafo único", "III", "a", "1". */
  label: string;
  /** Stable id inside the norm: "art11", "art11§9", "art11§9-III-a". */
  key: string;
  parentKey: string | null;
  /** Number of ancestors: 0 for an article. */
  depth: number;
  /** Order of appearance in the norm, from 1. */
  position: number;
  /** "LC 214/2025, art. 11, § 9º". */
  citation: string;
  /** Wording without its label and without the source's amendment notes. */
  text: string;
  status: ParsedStatus;
  /** The source's own amendment notes, joined, e.g. "(Redação dada pela ...)". */
  marker: string | null;
  /** The norm named by the first amendment note, when there is one. */
  amendedBy: NormRef | null;
  /** Divisions the provision sits in: ["TÍTULO I - Disposições Gerais", ...]. */
  headings: string[];
}

export interface ParsedNorm {
  provisions: ParsedProvision[];
  /** Lines the parser could not place. Worth reading after a new source. */
  warnings: string[];
}

export interface ParseOptions {
  /** Short name used in citations, e.g. "LC 214/2025". */
  shortName: string;
}

const LEVEL: Record<ProvisionKind, number> = {
  artigo: 0,
  paragrafo: 1,
  paragrafo_unico: 1,
  inciso: 2,
  alinea: 3,
  item: 4,
};

const ORDINAL = '(?:[º°]|o(?![a-zà-ú]))';
const AFTER_NUMBER = '(?=[\\s.\\-–—:]|$)\\s*[.\\-–—:]?\\s*(.*)$';

const ARTICLE = new RegExp(
  `^Art\\.?\\s*(\\d+(?:\\.\\d{3})*)${ORDINAL}?(?:-([A-Z]{1,2}))?${AFTER_NUMBER}`,
);
const PARAGRAPH = new RegExp(
  `^§\\s*(\\d+(?:\\.\\d{3})*)${ORDINAL}?(?:-([A-Z]{1,2}))?${AFTER_NUMBER}`,
);
const SOLE_PARAGRAPH = /^Par[áa]grafo\s+[úu]nico\s*[.\-–—:]?\s*(.*)$/i;
const INCISO = /^([IVXLCDM]+)(?:-([A-Z]{1,2}))?\s*[-–—]\s+(.*)$/;
const ROMAN = /^M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/;
const ALINEA = /^([a-z]{1,2})\)\s*(.*)$/;
const ITEM = /^(\d{1,2}(?:\.\d{1,2})*)\s*[.)]\s+(.*)$/;

const HEADING =
  /^(PARTE|LIVRO|T[ÍI]TULO|CAP[ÍI]TULO|SE[ÇC][ÃA]O|SUBSE[ÇC][ÃA]O)\s+([IVXLCDM]+(?:-[A-Z]{1,2})?|[ÚU]NIC[OA]|PRIMEIRO|SEGUNDO|TERCEIRO|QUARTO|QUINTO|GERAL|ESPECIAL|\d+)\b[\s.\-–—:]*(.*)$/i;
const PARAGRAPH_RANGE =
  /^§§\s*(\d+)[º°]?\s*(e|a|ao)\s*(\d+)[º°]?(?=[\s.\-–—(]|$)[\s.\-–—]*(.*)$/i;
const RANGE =
  /^Arts\.?\s*(\d+)[º°]?\s*(?:a|ao)\s*(\d+)[º°]?(?=[\s.\-–—(]|$)[\s.\-–—]*(.*)$/i;

/** Level for a division title that comes with no "CAPÍTULO"-style line. */
const UNTYPED_LEVEL = 6;

const HEADING_LEVEL: Record<string, number> = {
  PARTE: 0,
  LIVRO: 1,
  TITULO: 2,
  CAPITULO: 3,
  SECAO: 4,
  SUBSECAO: 5,
};

/** Notes the official text puts next to a provision. */
const NOTE = new RegExp(
  '\\((?:Reda[çc][ãa]o dada|Inclu[íi]d[oa]s?|Revogad[oa]s?|Vide|Vig[êe]ncia|VETADO|Promulga[çc][ãa]o|' +
    'Regulamento|Produ[çc][ãa]o de efeitos?|Renumerad[oa]s?|Suprimid[oa]s?|Express[ãa]o|Convertid[oa]|Declarad[oa]|Suspens[oa])[^()]*(?:\\)|$)',
  'gi',
);
const AMENDMENT_NOTE =
  /^\((?:Reda[çc][ãa]o dada|Inclu[íi]d|Renumerad|Suprimid|Revogad)/i;

const NORM_KINDS: [string, string][] = [
  ['Lei Complementar', 'lei_complementar'],
  ['Decreto-Lei', 'decreto_lei'],
  ['Ato Complementar', 'ato_complementar'],
  ['Emenda Constitucional', 'emenda_constitucional'],
  ['Decreto', 'decreto'],
  ['Lei', 'lei'],
];
const NORM_REF = new RegExp(
  `(${NORM_KINDS.map(([name]) => name).join('|')})\\s+n[º°o]\\s*([\\d.]+)([^)]{0,60})`,
  'i',
);

/** Reads the norm an amendment note names ("Lei Complementar nº 227, de 2026"). */
export function parseNormRef(note: string): NormRef | null {
  const match = NORM_REF.exec(note);
  if (!match) return null;
  const year = /\b(\d{4})\b/.exec(match[3])?.[1];
  if (!year) return null;
  const name = match[1].toLowerCase();
  const kind = NORM_KINDS.find(([n]) => n.toLowerCase() === name)?.[1];
  if (!kind) return null;
  return { kind, number: match[2].replace(/\./g, ''), year: Number(year) };
}

interface Designator {
  kind: ProvisionKind;
  /** Article number and suffix ("98", "A" for art. 98-A); only for articles. */
  article?: { number: number; suffix: string };
  label: string;
  /** Piece appended to the parent's key. */
  keyPart: string;
  rest: string;
}

function ordinal(n: string): string {
  return /^\d$/.test(n) ? `${n}º` : n;
}

function designate(line: string): Designator | null {
  let m = ARTICLE.exec(line);
  if (m) {
    const suffix = m[2] ? `-${m[2]}` : '';
    return {
      kind: 'artigo',
      article: { number: Number(m[1].replace(/\./g, '')), suffix: m[2] ?? '' },
      label: `art. ${ordinal(m[1])}${suffix}`,
      keyPart: `art${m[1].replace(/\./g, '')}${suffix}`,
      rest: m[3],
    };
  }
  m = PARAGRAPH.exec(line);
  if (m) {
    const suffix = m[2] ? `-${m[2]}` : '';
    return {
      kind: 'paragrafo',
      label: `§ ${ordinal(m[1])}${suffix}`,
      keyPart: `§${m[1].replace(/\./g, '')}${suffix}`,
      rest: m[3],
    };
  }
  m = SOLE_PARAGRAPH.exec(line);
  if (m) {
    return {
      kind: 'paragrafo_unico',
      label: 'parágrafo único',
      keyPart: '§u',
      rest: m[1],
    };
  }
  m = INCISO.exec(line);
  if (m && ROMAN.test(m[1])) {
    const suffix = m[2] ? `-${m[2]}` : '';
    return {
      kind: 'inciso',
      label: `${m[1]}${suffix}`,
      keyPart: `-${m[1]}${suffix}`,
      rest: m[3],
    };
  }
  m = ALINEA.exec(line);
  if (m) {
    return {
      kind: 'alinea',
      label: m[1],
      keyPart: `-${m[1]}`,
      rest: m[2],
    };
  }
  m = ITEM.exec(line);
  if (m) {
    return { kind: 'item', label: m[1], keyPart: `-${m[1]}`, rest: m[2] };
  }
  return null;
}

/** A line made only of amendment notes ("(Redação dada pela ...)"). */
function isNoteLine(line: string): boolean {
  const notes = line.match(NOTE);
  if (!notes) return false;
  return line.replace(NOTE, '').replace(/[\s.;,]/g, '') === '';
}

interface Draft {
  kind: ProvisionKind;
  label: string;
  key: string;
  parentKey: string | null;
  depth: number;
  level: number;
  citationLabels: string[];
  raw: string;
  headings: string[];
  /** Built from a struck-through provision whose only live text is "(Revogado ...)". */
  fromStruck: boolean;
}

function finish(
  draft: Draft,
  shortName: string,
  position: number,
): ParsedProvision {
  const notes = draft.raw.match(NOTE) ?? [];
  let text = normalizeSpace(draft.raw.replace(NOTE, ' '));
  // "Produção de efeitos" is a link label the source leaves at the end of a line.
  text = text.replace(/\s*Produção de efeitos$/, '');
  if (/^[\s.;,:–—-]*$/.test(text)) text = '';

  let status: ParsedStatus = 'vigente';
  if (notes.some((n) => /^\(VETADO/i.test(n))) status = 'vetado';
  else if (!text && notes.some((n) => /^\(Revogad/i.test(n))) {
    status = 'revogado';
  }

  // The first amendment note that names a norm: "(Revogado)" alone names none.
  const amendedBy =
    notes
      .filter((n) => AMENDMENT_NOTE.test(n))
      .map((n) => parseNormRef(n))
      .find((ref) => ref !== null) ?? null;
  return {
    kind: draft.kind,
    label: draft.label,
    key: draft.key,
    parentKey: draft.parentKey,
    depth: draft.depth,
    position,
    citation: [shortName, ...draft.citationLabels].join(', '),
    text,
    status,
    marker: notes.length ? notes.map((n) => n.trim()).join(' ') : null,
    amendedBy,
    headings: draft.headings,
  };
}

interface ArticleNumber {
  number: number;
  suffix: string;
}

/**
 * Articles of a norm come in order: n, then n-A, n-B, then n+1. Anything else
 * is wording quoted from another norm, which an amending law carries inside
 * its own articles.
 */
function followsArticle(
  last: ArticleNumber | null,
  next: ArticleNumber,
): boolean {
  if (!last) return true;
  if (next.number === last.number + 1) return next.suffix === '';
  return (
    next.number === last.number &&
    next.suffix !== '' &&
    (last.suffix === '' || next.suffix > last.suffix)
  );
}

/**
 * Turns the paragraphs of an official text into provisions: articles,
 * paragraphs, items and sub-items, with their parents and amendment notes.
 *
 * The official HTML has no semantic structure, so the labels at the start of
 * each paragraph ("Art. 5º", "§ 2º", "III -", "a)") carry the hierarchy.
 * Struck-through text is not in force and is ignored, except for a revoked
 * provision whose whole text is struck: that one is kept, with no text and
 * status "revogado". Wording that an amending law quotes for another norm is
 * skipped, and parsing stops at the first annex or the signature block.
 */
export function parseProvisions(
  input: ReadonlyArray<string | SourceParagraph>,
  { shortName }: ParseOptions,
): ParsedNorm {
  // Some lines hold several revoked articles one after the other.
  const lines: SourceParagraph[] = [];
  for (const item of input) {
    const paragraph =
      typeof item === 'string' ? { text: item, struck: '' } : item;
    const [first, ...rest] = paragraph.text.split(/(?<=\))\s+(?=Art\.\s*\d)/);
    lines.push({ text: first, struck: paragraph.struck });
    for (const text of rest) lines.push({ text, struck: '' });
  }

  const drafts: Draft[] = [];
  const warnings: string[] = [];
  const byKey = new Map<string, Draft>();
  let stack: Draft[] = [];
  const headings: string[] = [];
  let pendingHeading: number | null = null;
  let quoteDepth = 0;
  let ignoring = false;
  let lastArticle: ArticleNumber | null = null;

  const warn = (message: string, line: string) => {
    if (warnings.length < 200) {
      warnings.push(`${message}: ${line.slice(0, 120)}`);
    }
  };

  const open = (
    designator: Designator,
    raw: string,
    fromStruck: boolean,
  ): void => {
    const level = LEVEL[designator.kind];
    const above = stack.filter((d) => d.level < level);
    // Parent: the closest provision above this one in the hierarchy.
    let parentIndex = -1;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].level < level) {
        parentIndex = i;
        break;
      }
    }
    const parent = parentIndex >= 0 ? stack[parentIndex] : null;
    let key = parent
      ? `${parent.key}${designator.keyPart}`
      : designator.keyPart;

    const existing = byKey.get(key);
    if (existing) {
      if (fromStruck) return; // the live wording is already there
      if (existing.fromStruck) {
        // The live wording follows its struck placeholder: keep only this one.
        drafts.splice(drafts.indexOf(existing), 1);
        byKey.delete(key);
        stack = stack.filter((d) => d !== existing);
        return open(designator, raw, false);
      }
      warn('duplicate key', raw);
      let n = 2;
      while (byKey.has(`${key}~${n}`)) n++;
      key = `${key}~${n}`;
    }

    const draft: Draft = {
      kind: designator.kind,
      label: designator.label,
      key,
      parentKey: parent?.key ?? null,
      depth: above.length,
      level,
      citationLabels: [...(parent?.citationLabels ?? []), designator.label],
      raw,
      headings: headings.filter(Boolean),
      fromStruck,
    };
    drafts.push(draft);
    byKey.set(key, draft);
    stack = [...above, draft];
  };

  for (let index = 0; index < lines.length; index++) {
    const { text: line, struck } = lines[index];
    if (!line) continue;

    // A revoked provision is struck whole; only its "(Revogado ...)" note is live.
    let designator: Designator | null = null;
    let raw = '';
    let fromStruck = false;
    if (struck && isNoteLine(line) && /^\(Revogad/i.test(line)) {
      designator = designate(struck);
      raw = line;
      fromStruck = designator !== null;
    }

    const range = designator ? null : RANGE.exec(line);
    if (range) {
      // "Arts. 52 a 58 (Revogados ...)": one revoked article per number.
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (
        !ignoring &&
        followsArticle(lastArticle, { number: from, suffix: '' })
      ) {
        for (let n = from; n <= to; n++) {
          open(
            {
              kind: 'artigo',
              article: { number: n, suffix: '' },
              label: `art. ${ordinal(String(n))}`,
              keyPart: `art${n}`,
              rest: '',
            },
            range[3],
            false,
          );
        }
        lastArticle = { number: to, suffix: '' };
        quoteDepth = 0;
      }
      continue;
    }

    const paragraphs = designator ? null : PARAGRAPH_RANGE.exec(line);
    if (paragraphs && !ignoring && quoteDepth === 0 && drafts.length > 0) {
      // "§§ 4º e 5º (Revogados ...)": one revoked paragraph per number.
      const from = Number(paragraphs[1]);
      const to = Number(paragraphs[3]);
      const numbers =
        paragraphs[2].toLowerCase() === 'e'
          ? [from, to]
          : Array.from({ length: to - from + 1 }, (_, i) => from + i);
      for (const n of numbers) {
        open(
          {
            kind: 'paragrafo',
            label: `§ ${ordinal(String(n))}`,
            keyPart: `§${n}`,
            rest: '',
          },
          paragraphs[4],
          false,
        );
      }
      continue;
    }

    if (!designator) {
      designator = designate(line);
      raw = designator?.rest ?? '';
    }

    const opens = line.match(/“/g)?.length ?? 0;
    const closes = line.match(/”/g)?.length ?? 0;

    if (designator?.kind === 'artigo' && designator.article) {
      if (!followsArticle(lastArticle, designator.article)) {
        ignoring = true; // quoted from another norm
        quoteDepth = Math.max(0, quoteDepth + opens - closes);
        continue;
      }
      ignoring = false;
      quoteDepth = 0;
      lastArticle = designator.article;
    } else {
      const inQuote = quoteDepth > 0 || line.startsWith('“');
      quoteDepth = Math.max(0, quoteDepth + opens - closes);
      if (inQuote || ignoring) continue;
      // An annex or the signature block ends the articles.
      if (drafts.length > 0 && /^(ANEXO\b|Bras[ií]lia,)/i.test(line)) break;
    }

    const heading = designator ? null : HEADING.exec(line);
    if (heading && line.length <= 200) {
      const name = heading[1]
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase();
      const level = HEADING_LEVEL[name];
      headings.length = level;
      headings[level] = [
        heading[1].toUpperCase(),
        heading[2],
        heading[3] && `- ${heading[3]}`,
      ]
        .filter(Boolean)
        .join(' ');
      pendingHeading = heading[3] ? null : level;
      continue;
    }

    if (designator) {
      pendingHeading = null;
      if (drafts.length === 0 && designator.kind !== 'artigo') continue;
      open(designator, raw, fromStruck);
      continue;
    }

    if (pendingHeading !== null) {
      // The line after "CAPÍTULO II" is the division's title; notes can sit in between.
      if (isNoteLine(line)) continue;
      headings[pendingHeading] = `${headings[pendingHeading]} - ${line}`;
      pendingHeading = null;
      continue;
    }

    if (drafts.length === 0) continue;

    const last = drafts[drafts.length - 1];
    if (isNoteLine(line)) {
      last.raw = `${last.raw} ${line}`;
      continue;
    }
    // A table row from a scale printed as plain paragraphs: not a provision.
    if (/\.{5,}/.test(line) || /^[\d.,%\s]+$/.test(line)) {
      warn(`dropped table-like line after ${last.key}`, line);
      continue;
    }
    // A title with no "CAPÍTULO" line before it: the next provision is an article.
    if (!/[.;:,]$/.test(line) && line.length <= 160) {
      const next = lines
        .slice(index + 1)
        .find((l) => l.text && !isNoteLine(l.text));
      if (next && ARTICLE.test(next.text)) {
        headings.length = Math.min(headings.length, UNTYPED_LEVEL);
        headings[UNTYPED_LEVEL] = line;
        continue;
      }
    }
    // A line with no label: keep it with the provision it follows, and report it.
    warn(`unplaced line after ${last.key}`, line);
    last.raw = `${last.raw} ${line}`;
  }

  return {
    provisions: drafts.map((d, i) => finish(d, shortName, i + 1)),
    warnings,
  };
}
