export type TextPart =
  { kind: 'text'; value: string } | { kind: 'cite'; ids: string[] };

const CITE = /\[\s*(S\d+(?:\s*,\s*S\d+)*)\s*\]/g;

/** Splits an answer into plain text and source markers: "[S1]", "[S1, S2]". */
export function splitCitations(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const match of text.matchAll(CITE)) {
    const start = match.index ?? 0;
    if (start > last) {
      parts.push({ kind: 'text', value: text.slice(last, start) });
    }
    parts.push({
      kind: 'cite',
      ids: match[1].split(',').map((id) => id.trim()),
    });
    last = start + match[0].length;
  }
  if (last < text.length) {
    parts.push({ kind: 'text', value: text.slice(last) });
  }
  return parts;
}
