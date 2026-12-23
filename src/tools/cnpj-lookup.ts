import { z } from 'zod';
import { isValidCnpj, normalizeTaxId } from '../extraction/tax-id.js';
import { ToolError } from './tool-error.js';

export const BRASIL_API_URL = 'https://brasilapi.com.br/api/cnpj/v1';
/** Registry data changes slowly; a day keeps repeated lookups off the API. */
export const CNPJ_CACHE_MS = 24 * 60 * 60 * 1000;
const CNPJ_CACHE_SIZE = 1000;

/** The company fields TaxCite returns. Partners (qsa) and contacts are left out. */
export interface CompanyRecord {
  cnpj: string;
  legalName: string;
  tradeName: string | null;
  status: string;
  statusSince: string | null;
  mainActivity: { code: string; description: string } | null;
  legalNature: string | null;
  municipality: string | null;
  uf: string | null;
  startDate: string | null;
  simplesNacional: boolean | null;
  mei: boolean | null;
}

const brasilApiSchema = z.object({
  cnpj: z.string(),
  razao_social: z.string(),
  nome_fantasia: z.string().nullish(),
  descricao_situacao_cadastral: z.string().nullish(),
  data_situacao_cadastral: z.string().nullish(),
  cnae_fiscal: z.union([z.number(), z.string()]).nullish(),
  cnae_fiscal_descricao: z.string().nullish(),
  natureza_juridica: z.string().nullish(),
  municipio: z.string().nullish(),
  uf: z.string().nullish(),
  data_inicio_atividade: z.string().nullish(),
  opcao_pelo_simples: z.boolean().nullish(),
  opcao_pelo_mei: z.boolean().nullish(),
});

export interface CnpjLookup {
  lookup(cnpj: string): Promise<CompanyRecord>;
}

/** BrasilAPI's CNPJ endpoint (public registry data, no key), with a cache. */
export function createCnpjLookup(
  options: { url?: string; fetchFn?: typeof fetch; now?: () => number } = {},
): CnpjLookup {
  const url = options.url ?? BRASIL_API_URL;
  const fetchFn = options.fetchFn ?? fetch;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { at: number; record: CompanyRecord }>();

  return {
    async lookup(input) {
      const cnpj = normalizeTaxId(input);
      if (!isValidCnpj(cnpj)) {
        throw new ToolError(
          `"${input}" is not a valid CNPJ: its check digits do not match. Copy it again from the document.`,
        );
      }
      const hit = cache.get(cnpj);
      if (hit && now() - hit.at < CNPJ_CACHE_MS) return hit.record;

      const unavailable = (why: string) =>
        new ToolError(
          `The public CNPJ registry (BrasilAPI) did not answer (${why}). Try again in a few minutes.`,
        );
      let response: Response;
      try {
        response = await fetchFn(`${url}/${cnpj}`, {
          // BrasilAPI refuses requests without a User-Agent (403), as Node's fetch sends them.
          headers: { accept: 'application/json', 'user-agent': 'taxcite/1.0' },
          signal: AbortSignal.timeout(15_000),
        });
      } catch (error) {
        throw unavailable(
          (error as Error).name === 'TimeoutError'
            ? 'timeout'
            : 'network error',
        );
      }
      if (response.status === 404) {
        throw new ToolError(
          `CNPJ ${cnpj} is not in the public registry. It may be new, or mistyped.`,
        );
      }
      if (!response.ok) throw unavailable(`HTTP ${response.status}`);
      const d = brasilApiSchema.parse(await response.json());
      const record: CompanyRecord = {
        cnpj: normalizeTaxId(d.cnpj),
        legalName: d.razao_social,
        tradeName: d.nome_fantasia || null,
        status: d.descricao_situacao_cadastral ?? 'unknown',
        statusSince: d.data_situacao_cadastral ?? null,
        mainActivity:
          d.cnae_fiscal != null
            ? {
                code: String(d.cnae_fiscal),
                description: d.cnae_fiscal_descricao ?? '',
              }
            : null,
        legalNature: d.natureza_juridica ?? null,
        municipality: d.municipio ?? null,
        uf: d.uf ?? null,
        startDate: d.data_inicio_atividade ?? null,
        simplesNacional: d.opcao_pelo_simples ?? null,
        mei: d.opcao_pelo_mei ?? null,
      };
      if (cache.size >= CNPJ_CACHE_SIZE) {
        cache.delete(cache.keys().next().value as string);
      }
      cache.set(cnpj, { at: now(), record });
      return record;
    },
  };
}
