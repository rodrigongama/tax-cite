/** Helpers for provision keys built by the parser ("art11§9-III-a", "art13§u", "art5-A"). */

export interface ProvisionRef {
  norm: string;
  key: string;
}

/** "LC 214/2025:art11§9" → { norm: "LC 214/2025", key: "art11§9" }. */
export function parseRef(ref: string): ProvisionRef {
  const i = ref.lastIndexOf(':');
  return { norm: ref.slice(0, i), key: ref.slice(i + 1) };
}

const ROMAN = /^[IVXLC]+$/;

/**
 * `child` is `parent` itself or sits under it ("art11-X-a-1" under "art11-X").
 * A lettered article ("art155-A") is a different article, not a part of art155.
 */
export function isWithin(child: string, parent: string): boolean {
  if (child === parent) return true;
  if (!child.startsWith(parent)) return false;
  const rest = child.slice(parent.length);
  if (rest.startsWith('§')) return true;
  if (!rest.startsWith('-')) return false;
  const segment = rest.slice(1).split(/[-§]/)[0];
  const parentIsArticle = /^art\d+(?:-[A-Z])?$/.test(parent);
  // Under an article, "-A" is a lettered article; "-I", "-IV" are items.
  return !(parentIsArticle && /^[A-Z]$/.test(segment) && !ROMAN.test(segment));
}

/** The article a key belongs to: "art11§9-III" → "art11". */
export function articleKey(key: string): string {
  const m = /^art\d+(?:-([A-Z]))?/.exec(key)!;
  return m[1] && ROMAN.test(m[1]) ? m[0].slice(0, -2) : m[0];
}
