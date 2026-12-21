import type { ParsedProvision, ProvisionKind } from './legal-structure.js';

/** Name of the strategy, stored in `chunk_set.strategy`. */
export const CHUNK_STRATEGY = 'provision-with-context';

export interface ChunkParams {
  /**
   * An article whose text, with all its paragraphs and items, fits in this many
   * characters becomes one chunk. Longer articles are split by provision.
   */
  maxArticleChars: number;
}

export const DEFAULT_CHUNK_PARAMS: ChunkParams = { maxArticleChars: 1500 };

export interface ChunkDraft {
  /** `key` of the provision whose wording the chunk quotes. */
  provisionKey: string;
  ordinal: number;
  /** What is embedded and searched: context header, then the text. */
  content: string;
  /** Estimate (4 characters per token), not the embedding model's own count. */
  tokenCount: number;
  metadata: {
    norm: string;
    citation: string;
    kind: ProvisionKind;
    headings: string[];
    /** True when the chunk holds a whole article, paragraphs and items included. */
    wholeArticle: boolean;
  };
}

/** Only wording in force is indexed. */
const isIndexable = (p: ParsedProvision) =>
  p.status === 'vigente' && p.text !== '';

type LineParts = Pick<ParsedProvision, 'kind' | 'label' | 'text'>;

/** The label as the law writes it at the start of the line. */
function lineLabel(p: LineParts): string {
  switch (p.kind) {
    case 'artigo': {
      const label = `${p.label[0].toUpperCase()}${p.label.slice(1)}`;
      return label.endsWith('º') ? label : `${label}.`;
    }
    case 'paragrafo':
      return p.label;
    case 'paragrafo_unico':
      return 'Parágrafo único.';
    case 'inciso':
      return `${p.label} -`;
    case 'alinea':
      return `${p.label})`;
    case 'item':
      return `${p.label}.`;
  }
}

/** One provision as a line of the law: "III - o local da prestação do serviço". */
export const provisionLine = (p: LineParts) => `${lineLabel(p)} ${p.text}`;
const line = provisionLine;

function header(shortName: string, p: ParsedProvision): string {
  return [shortName, ...p.headings].join(' | ');
}

function draft(
  shortName: string,
  provision: ParsedProvision,
  lines: string[],
  wholeArticle: boolean,
): ChunkDraft {
  const content = [header(shortName, provision), ...lines].join('\n');
  return {
    provisionKey: provision.key,
    ordinal: 0,
    content,
    tokenCount: Math.ceil(content.length / 4),
    metadata: {
      norm: shortName,
      citation: provision.citation,
      kind: provision.kind,
      headings: provision.headings,
      wholeArticle,
    },
  };
}

/**
 * Splits the provisions of one norm into chunks.
 *
 * - A short article (see `maxArticleChars`) is one chunk with its paragraphs
 *   and items, so a question about it finds the whole rule.
 * - A longer article is split by provision. A paragraph or item chunk starts
 *   with the text of the provisions above it (the caput, the item it belongs
 *   to), because "III - o local da prestação do serviço" means nothing alone.
 * - Every chunk starts with the norm and its divisions (book, title, chapter).
 * - Revoked and vetoed provisions have no chunk.
 *
 * `provisions` must be in order of appearance, as the parser returns them.
 */
export function chunkProvisions(
  provisions: ParsedProvision[],
  params: ChunkParams = DEFAULT_CHUNK_PARAMS,
): ChunkDraft[] {
  const shortName = provisions[0]?.citation.split(', ')[0] ?? '';
  const byKey = new Map(provisions.map((p) => [p.key, p]));

  // One group per article: the article and everything below it.
  const groups: ParsedProvision[][] = [];
  for (const p of provisions) {
    if (p.kind === 'artigo' || groups.length === 0) groups.push([p]);
    else groups[groups.length - 1].push(p);
  }

  const chunks: ChunkDraft[] = [];
  for (const group of groups) {
    const [article, ...below] = group;
    const live = group.filter(isIndexable);
    if (live.length === 0) continue;

    if (isIndexable(article) && below.some(isIndexable)) {
      const lines = live.map(line);
      if (lines.join('\n').length <= params.maxArticleChars) {
        chunks.push(draft(shortName, article, lines, true));
        continue;
      }
    }

    for (const p of live) {
      const above: ParsedProvision[] = [];
      for (let key = p.parentKey; key;) {
        const parent = byKey.get(key);
        if (!parent) break;
        if (isIndexable(parent)) above.unshift(parent);
        key = parent.parentKey;
      }
      chunks.push(draft(shortName, p, [...above, p].map(line), false));
    }
  }
  return chunks;
}
