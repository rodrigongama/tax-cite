import { parse } from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

/** Tags the source never uses for content we want. */
const SKIPPED_TAGS = new Set(['script', 'style', 'head', 'noscript']);

/** Tags that mark text as struck through (old wording kept by the compiled texts). */
const STRIKE_TAGS = new Set(['strike', 's', 'del']);

/** The Planalto files are windows-1252, not UTF-8. */
export function decodeSource(bytes: Uint8Array): string {
  return new TextDecoder('windows-1252').decode(bytes);
}

function isElement(node: Node): node is Element {
  return 'tagName' in node;
}

function isStruck(element: Element): boolean {
  if (STRIKE_TAGS.has(element.tagName)) return true;
  const style = element.attrs.find((a) => a.name === 'style')?.value ?? '';
  return /line-through/i.test(style);
}

/** Text of a paragraph, split into what is in force and what is struck through. */
function collectText(
  node: Node,
  live: string[],
  struck: string[],
  inStruck = false,
): void {
  if (node.nodeName === '#text' && 'value' in node) {
    (inStruck ? struck : live).push(node.value);
    return;
  }
  if (!isElement(node)) {
    if ('childNodes' in node) {
      for (const child of node.childNodes) {
        collectText(child, live, struck, inStruck);
      }
    }
    return;
  }
  if (SKIPPED_TAGS.has(node.tagName)) return;
  if (node.tagName === 'br') {
    (inStruck ? struck : live).push(' ');
    return;
  }
  const nowStruck = inStruck || isStruck(node);
  for (const child of node.childNodes) {
    collectText(child, live, struck, nowStruck);
  }
}

function collectParagraphs(node: Node, out: Element[]): void {
  if (isElement(node)) {
    // Tables hold annexes and numeric scales; they are not provisions.
    if (SKIPPED_TAGS.has(node.tagName) || node.tagName === 'table') return;
    if (node.tagName === 'p') {
      out.push(node);
      return;
    }
  }
  if ('childNodes' in node) {
    for (const child of node.childNodes) collectParagraphs(child, out);
  }
}

/** Collapses whitespace, including the non-breaking spaces the source is full of. */
export function normalizeSpace(text: string): string {
  return text
    .replace(/[\u00a0\u2007\u202f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** One paragraph of an official text. */
export interface SourceParagraph {
  /** Text in force. */
  text: string;
  /** Text struck through (old wording or revoked text). Empty when there is none. */
  struck: string;
}

/**
 * Reads an official HTML text as a list of paragraphs in document order.
 *
 * Compiled texts keep the old wording of an amended provision, struck
 * through, next to the new one. The struck part is kept apart from the live
 * text so that only what is in force gets indexed; a revoked provision is
 * struck whole and leaves just its "(Revogado ...)" note as live text.
 * Paragraphs with no text are removed, and so is everything inside tables.
 */
export function htmlToParagraphs(html: string): SourceParagraph[] {
  const document = parse(html);
  const elements: Element[] = [];
  collectParagraphs(document, elements);

  const result: SourceParagraph[] = [];
  for (const element of elements) {
    const live: string[] = [];
    const struck: string[] = [];
    collectText(element, live, struck);
    const text = normalizeSpace(live.join(''));
    const struckText = normalizeSpace(struck.join(''));
    if (text || struckText) result.push({ text, struck: struckText });
  }
  return result;
}
