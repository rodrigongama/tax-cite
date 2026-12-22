import { z } from 'zod';

/**
 * Client for the public API of PNCP (Portal Nacional de Contratações Públicas),
 * where every public body publishes its contracts under Lei 14.133/2021.
 * No key is needed. Docs: https://pncp.gov.br/api/consulta/swagger-ui/index.html
 */
export const PNCP_CONSULTA_URL = 'https://pncp.gov.br/api/consulta/v1';
export const PNCP_API_URL = 'https://pncp.gov.br/pncp-api/v1';

/** `tipoContrato.id` of a contract's first instrument (not an amendment or a purchase order). */
export const INITIAL_CONTRACT_TYPE = 1;

const named = z.object({ id: z.number(), nome: z.string() });

/** The fields TaxCite uses; the API returns more. */
export const pncpContractSchema = z.object({
  numeroControlePNCP: z.string(),
  anoContrato: z.number(),
  sequencialContrato: z.number(),
  numeroContratoEmpenho: z.string().nullable(),
  tipoContrato: named,
  categoriaProcesso: named.nullable(),
  orgaoEntidade: z.object({
    cnpj: z.string(),
    razaoSocial: z.string(),
    /** F federal, E state, M municipal, N not stated. */
    esferaId: z.string(),
  }),
  unidadeOrgao: z.object({
    ufSigla: z.string(),
    municipioNome: z.string(),
  }),
  tipoPessoa: z.string().nullable(),
  niFornecedor: z.string(),
  nomeRazaoSocialFornecedor: z.string(),
  objetoContrato: z.string(),
  valorGlobal: z.number().nullable(),
  dataAssinatura: z.string().nullable(),
  dataVigenciaInicio: z.string().nullable(),
  dataVigenciaFim: z.string().nullable(),
});
export type PncpContract = z.infer<typeof pncpContractSchema>;

const contractPageSchema = z.object({
  data: z.array(pncpContractSchema),
  totalPaginas: z.number(),
  totalRegistros: z.number(),
});
export type PncpContractPage = z.infer<typeof contractPageSchema>;

export const pncpFileSchema = z.object({
  sequencialDocumento: z.number(),
  tipoDocumentoNome: z.string(),
  titulo: z.string(),
  url: z.string(),
});
export type PncpFile = z.infer<typeof pncpFileSchema>;

/** "49942422000175-2-000467/2026" → the body's CNPJ, year and sequence of the contract. */
export function parseControlNumber(controlNumber: string): {
  cnpj: string;
  year: number;
  sequence: number;
} {
  const match = /^(\d{14})-2-(\d{6})\/(\d{4})$/.exec(controlNumber.trim());
  if (!match) {
    throw new Error(
      `"${controlNumber}" is not a PNCP contract control number (CNPJ-2-NNNNNN/YYYY)`,
    );
  }
  return {
    cnpj: match[1],
    sequence: Number(match[2]),
    year: Number(match[3]),
  };
}

/** Public page of a contract on pncp.gov.br, for people to check the source. */
export function contractPageUrl(controlNumber: string): string {
  const { cnpj, year, sequence } = parseControlNumber(controlNumber);
  return `https://pncp.gov.br/app/contratos/${cnpj}/${year}/${sequence}`;
}

export interface PncpClientOptions {
  consultaUrl?: string;
  apiUrl?: string;
  /** Retries after a rate limit (429) or a server error (5xx). */
  maxRetries?: number;
  /** Wait before the first retry; doubles on each one. */
  retryDelayMs?: number;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const compactDate = (isoDate: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    throw new Error(`Expected a date as YYYY-MM-DD, got "${isoDate}"`);
  }
  return isoDate.replaceAll('-', '');
};

export function createPncpClient(options: PncpClientOptions = {}) {
  const consultaUrl = options.consultaUrl ?? PNCP_CONSULTA_URL;
  const apiUrl = options.apiUrl ?? PNCP_API_URL;
  const maxRetries = options.maxRetries ?? 4;
  const retryDelayMs = options.retryDelayMs ?? 2000;
  const fetchFn = options.fetchFn ?? fetch;
  const sleep = options.sleep ?? wait;

  async function get(url: string): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await fetchFn(url, {
          headers: { accept: 'application/json, application/pdf, */*' },
        });
      } catch (error) {
        // PNCP drops connections under load (ECONNRESET): retry like a 5xx.
        if (attempt >= maxRetries) throw error;
        await sleep(retryDelayMs * 2 ** attempt);
        continue;
      }
      if (response.ok) return response;
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= maxRetries) {
        const body = await response.text().catch(() => '');
        throw new Error(
          `PNCP ${response.status} for ${url}: ${body.slice(0, 200)}`,
        );
      }
      await sleep(retryDelayMs * 2 ** attempt);
    }
  }

  return {
    /** Contracts published on PNCP between two dates (YYYY-MM-DD), one page at a time. */
    async listContracts(query: {
      from: string;
      to: string;
      page?: number;
      pageSize?: number;
    }): Promise<PncpContractPage> {
      const params = new URLSearchParams({
        dataInicial: compactDate(query.from),
        dataFinal: compactDate(query.to),
        pagina: String(query.page ?? 1),
        tamanhoPagina: String(query.pageSize ?? 500),
      });
      const response = await get(`${consultaUrl}/contratos?${params}`);
      // An empty page comes back as 204 with no body.
      if (response.status === 204) {
        return { data: [], totalPaginas: 0, totalRegistros: 0 };
      }
      return contractPageSchema.parse(await response.json());
    },

    /** One contract by its control number. */
    async getContract(controlNumber: string): Promise<PncpContract> {
      const { cnpj, year, sequence } = parseControlNumber(controlNumber);
      const response = await get(
        `${apiUrl}/orgaos/${cnpj}/contratos/${year}/${sequence}`,
      );
      return pncpContractSchema.parse(await response.json());
    },

    /** Files attached to a contract (the signed contract, annexes...). */
    async listFiles(controlNumber: string): Promise<PncpFile[]> {
      const { cnpj, year, sequence } = parseControlNumber(controlNumber);
      const response = await get(
        `${apiUrl}/orgaos/${cnpj}/contratos/${year}/${sequence}/arquivos`,
      );
      if (response.status === 204) return [];
      return z.array(pncpFileSchema).parse(await response.json());
    },

    async download(url: string): Promise<Buffer> {
      const response = await get(url);
      return Buffer.from(await response.arrayBuffer());
    },
  };
}

export type PncpClient = ReturnType<typeof createPncpClient>;

/**
 * A service contract with a company, as first signed: the kind the extractor is
 * built for. Purchases of goods, amendments and contracts with individuals are left out.
 */
export function isServiceContract(
  contract: PncpContract,
  minValue = 0,
): boolean {
  return (
    contract.tipoContrato.id === INITIAL_CONTRACT_TYPE &&
    contract.categoriaProcesso?.nome === 'Serviços' &&
    contract.tipoPessoa === 'PJ' &&
    (contract.valorGlobal ?? 0) >= minValue
  );
}
