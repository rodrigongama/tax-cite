import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { PageText } from '../extraction/pdf-text.js';
import {
  contractPageUrl,
  type PncpContract,
  type PncpFile,
} from './pncp-client.js';

/** Folder of the contract corpus, relative to the project root. */
export const CONTRACTS_DIR = 'data/contracts';

/** Text read from each PDF by `npm run contracts -- text`, one JSON per contract. */
export const CONTRACT_TEXT_DIR = join(CONTRACTS_DIR, 'text');

export interface ContractText {
  id: string;
  /** SHA-256 of the PDF the text was read from. */
  sha256: string;
  pages: PageText[];
}

/** The text of a contract, checked against the PDF it must come from. */
export function readContractText(
  source: ContractSource,
  dir = CONTRACT_TEXT_DIR,
): ContractText {
  const path = join(dir, `${source.id}.json`);
  if (!existsSync(path)) {
    throw new Error(
      `${path} is missing: run \`npm run contracts -- text ${source.id}\``,
    );
  }
  const text = JSON.parse(readFileSync(path, 'utf8')) as ContractText;
  if (text.sha256 !== source.sha256) {
    throw new Error(
      `${path} was read from another version of ${source.file}: run \`npm run contracts -- text ${source.id}\``,
    );
  }
  return text;
}

const SPHERES = {
  F: 'federal',
  E: 'state',
  M: 'municipal',
  N: 'not stated',
} as const;

export const contractSourceSchema = z.object({
  /** Stable id used by the answer key: c01, c02... */
  id: z.string().regex(/^c\d{2,}$/),
  /** Path under data/contracts. */
  file: z.string(),
  pncp_control_number: z.string(),
  pncp_url: z.string().url(),
  file_url: z.string().url(),
  file_title: z.string(),
  public_body: z.string(),
  sphere: z.enum(['federal', 'state', 'municipal', 'not stated']),
  uf: z.string(),
  supplier: z.string(),
  /** Subject as registered on PNCP, cut to one line. Not part of the answer key. */
  pncp_subject: z.string(),
  downloaded_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().positive(),
});
export type ContractSource = z.infer<typeof contractSourceSchema>;

export const contractManifestSchema = z.object({
  description: z.string(),
  contracts: z.array(contractSourceSchema),
});
export type ContractManifest = z.infer<typeof contractManifestSchema>;

export const sha256 = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');

export function readManifest(dir = CONTRACTS_DIR): ContractManifest {
  return contractManifestSchema.parse(
    JSON.parse(readFileSync(join(dir, 'sources.json'), 'utf8')),
  );
}

export function writeManifest(
  manifest: ContractManifest,
  dir = CONTRACTS_DIR,
): void {
  writeFileSync(
    join(dir, 'sources.json'),
    `${JSON.stringify(contractManifestSchema.parse(manifest), null, 2)}\n`,
  );
}

/** c01, c02, ... after the highest id in the manifest. */
export function nextContractId(manifest: ContractManifest): string {
  const highest = Math.max(
    0,
    ...manifest.contracts.map((c) => Number(c.id.slice(1))),
  );
  return `c${String(highest + 1).padStart(2, '0')}`;
}

/** Builds the manifest entry for a downloaded contract file. */
export function toContractSource(
  id: string,
  contract: PncpContract,
  file: PncpFile,
  bytes: Buffer,
  downloadedOn: string,
): ContractSource {
  return {
    id,
    file: `raw/${id}.pdf`,
    pncp_control_number: contract.numeroControlePNCP,
    pncp_url: contractPageUrl(contract.numeroControlePNCP),
    file_url: file.url,
    file_title: file.titulo,
    public_body: contract.orgaoEntidade.razaoSocial,
    sphere:
      SPHERES[contract.orgaoEntidade.esferaId as keyof typeof SPHERES] ??
      'not stated',
    uf: contract.unidadeOrgao.ufSigla,
    supplier: contract.nomeRazaoSocialFornecedor,
    pncp_subject: contract.objetoContrato.replace(/\s+/g, ' ').trim(),
    downloaded_on: downloadedOn,
    sha256: sha256(bytes),
    bytes: bytes.length,
  };
}

/** Reads a contract file and checks it against the manifest before anything uses it. */
export function loadContract(
  source: ContractSource,
  dir = CONTRACTS_DIR,
): Buffer {
  const path = join(dir, source.file);
  if (!existsSync(path)) {
    throw new Error(
      `${source.file} is missing: run \`npm run contracts -- fetch\``,
    );
  }
  const bytes = readFileSync(path);
  const actual = sha256(bytes);
  if (actual !== source.sha256) {
    throw new Error(
      `${source.file}: sha256 ${actual} does not match sources.json (${source.sha256})`,
    );
  }
  return bytes;
}

/**
 * The file the extractor reads: the one PNCP labels "Contrato", else the first.
 * Titles often have no extension, so whether it is a PDF is checked on download.
 */
export function pickContractFile(files: PncpFile[]): PncpFile | undefined {
  return (
    files.find((f) => f.tipoDocumentoNome.toLowerCase() === 'contrato') ??
    files[0]
  );
}
