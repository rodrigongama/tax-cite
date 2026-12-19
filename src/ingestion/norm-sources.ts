import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** What the parser and the database need to know about a norm, beyond its text. */
export interface NormSource {
  /** Path under the data folder, as in sources.json. */
  file: string;
  /** Name used in citations: "LC 214/2025". */
  shortName: string;
  kind: string;
  number: string;
  year: number;
}

/**
 * The corpus. The amending law comes first: provisions of the other norms point
 * to it ("Redação dada pela Lei Complementar nº 227, de 2026").
 */
export const NORM_SOURCES: readonly NormSource[] = [
  {
    file: 'raw/lc-227-2026.html',
    shortName: 'LC 227/2026',
    kind: 'lei_complementar',
    number: '227',
    year: 2026,
  },
  {
    file: 'raw/lc-214-2025.html',
    shortName: 'LC 214/2025',
    kind: 'lei_complementar',
    number: '214',
    year: 2025,
  },
  {
    file: 'raw/ctn-lei-5172-1966.html',
    shortName: 'CTN',
    kind: 'lei',
    number: '5172',
    year: 1966,
  },
];

interface ManifestFile {
  file: string;
  norm: string;
  source_url: string;
  downloaded_on: string;
  sha256: string;
}

export interface LoadedSource extends NormSource {
  title: string;
  sourceUrl: string;
  sourceSha256: string;
  downloadedOn: string;
  bytes: Buffer;
}

/** Reads a source file and checks it against data/sources.json before anything uses it. */
export function loadSource(dataDir: string, source: NormSource): LoadedSource {
  const manifest = JSON.parse(
    readFileSync(join(dataDir, 'sources.json'), 'utf8'),
  ) as { files: ManifestFile[] };
  const entry = manifest.files.find((f) => f.file === source.file);
  if (!entry) throw new Error(`${source.file} is not in sources.json`);

  const bytes = readFileSync(join(dataDir, source.file));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== entry.sha256) {
    throw new Error(
      `${source.file}: sha256 ${sha256} does not match sources.json (${entry.sha256})`,
    );
  }
  return {
    ...source,
    title: entry.norm,
    sourceUrl: entry.source_url,
    sourceSha256: entry.sha256,
    downloadedOn: entry.downloaded_on,
    bytes,
  };
}
