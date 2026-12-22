import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  contractPageUrl,
  createPncpClient,
  isServiceContract,
  parseControlNumber,
  type PncpContract,
} from './pncp-client.js';

const contract: PncpContract = {
  numeroControlePNCP: '49942422000175-2-000467/2026',
  anoContrato: 2026,
  sequencialContrato: 467,
  numeroContratoEmpenho: '001870/2026',
  tipoContrato: { id: 1, nome: 'Contrato (termo inicial)' },
  categoriaProcesso: { id: 8, nome: 'Serviços' },
  orgaoEntidade: {
    cnpj: '49942422000175',
    razaoSocial: 'Secretaria do Turismo',
    esferaId: 'E',
  },
  unidadeOrgao: { ufSigla: 'TO', municipioNome: 'Palmas' },
  tipoPessoa: 'PJ',
  niFornecedor: '61445848000119',
  nomeRazaoSocialFornecedor: 'Fornecedor Ltda',
  objetoContrato: 'Show artístico',
  valorGlobal: 30000,
  dataAssinatura: '2026-03-26',
  dataVigenciaInicio: '2026-03-27',
  dataVigenciaFim: '2027-03-27',
};

describe('control numbers', () => {
  it('reads the CNPJ, year and sequence', () => {
    expect(parseControlNumber('49942422000175-2-000467/2026')).toEqual({
      cnpj: '49942422000175',
      year: 2026,
      sequence: 467,
    });
  });

  it('rejects a purchase or a malformed number', () => {
    expect(() => parseControlNumber('49942422000175-1-000538/2026')).toThrow(
      /not a PNCP contract control number/,
    );
    expect(() => parseControlNumber('467/2026')).toThrow();
  });

  it('builds the public page of the contract', () => {
    expect(contractPageUrl(contract.numeroControlePNCP)).toBe(
      'https://pncp.gov.br/app/contratos/49942422000175/2026/467',
    );
  });
});

describe('isServiceContract', () => {
  it('keeps a first service contract with a company above the minimum', () => {
    expect(isServiceContract(contract, 20000)).toBe(true);
  });

  it('leaves out amendments, goods, individuals and small values', () => {
    expect(
      isServiceContract({
        ...contract,
        tipoContrato: { id: 2, nome: 'Termo Aditivo' },
      }),
    ).toBe(false);
    expect(
      isServiceContract({
        ...contract,
        categoriaProcesso: { id: 2, nome: 'Compras' },
      }),
    ).toBe(false);
    expect(isServiceContract({ ...contract, categoriaProcesso: null })).toBe(
      false,
    );
    expect(isServiceContract({ ...contract, tipoPessoa: 'PF' })).toBe(false);
    expect(isServiceContract(contract, 50000)).toBe(false);
  });
});

describe('createPncpClient', () => {
  let server: Server;
  let baseUrl: string;
  let requests: string[];
  /** Status codes to answer with, one per request; empty means 200. */
  let script: number[];

  beforeAll(async () => {
    server = createServer((req, res) => {
      requests.push(req.url ?? '');
      const status = script.shift() ?? 200;
      if (status !== 200) {
        res.writeHead(status).end('busy');
        return;
      }
      if (req.url?.startsWith('/consulta/contratos')) {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(
            JSON.stringify({
              data: [contract],
              totalPaginas: 3,
              totalRegistros: 21,
            }),
          );
      } else if (req.url?.endsWith('/arquivos')) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify([
            {
              sequencialDocumento: 1,
              tipoDocumentoNome: 'Contrato',
              titulo: 'Contrato',
              url: `${baseUrl}/api/file/1`,
            },
          ]),
        );
      } else if (req.url?.startsWith('/api/file/')) {
        res.writeHead(200).end('%PDF-1.7 fake');
      } else {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify(contract));
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  beforeEach(() => {
    requests = [];
    script = [];
  });

  const client = (maxRetries = 0) =>
    createPncpClient({
      consultaUrl: `${baseUrl}/consulta`,
      apiUrl: `${baseUrl}/api`,
      maxRetries,
      sleep: async () => {},
    });

  it('lists contracts by publication date', async () => {
    const page = await client().listContracts({
      from: '2026-11-03',
      to: '2026-11-04',
      page: 2,
      pageSize: 10,
    });
    expect(page.data[0].numeroControlePNCP).toBe(contract.numeroControlePNCP);
    expect(requests).toEqual([
      '/consulta/contratos?dataInicial=20261103&dataFinal=20261104&pagina=2&tamanhoPagina=10',
    ]);
  });

  it('treats 204 as an empty page', async () => {
    script = [204];
    const page = await client().listContracts({
      from: '2026-11-03',
      to: '2026-11-03',
    });
    expect(page).toEqual({ data: [], totalPaginas: 0, totalRegistros: 0 });
  });

  it('rejects a date in another format', async () => {
    await expect(
      client().listContracts({ from: '03/11/2026', to: '2026-11-03' }),
    ).rejects.toThrow(/YYYY-MM-DD/);
  });

  it('finds a contract, its files and downloads one', async () => {
    const c = client();
    const found = await c.getContract(contract.numeroControlePNCP);
    const files = await c.listFiles(contract.numeroControlePNCP);
    const bytes = await c.download(files[0].url);
    expect(found.orgaoEntidade.cnpj).toBe('49942422000175');
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(requests).toEqual([
      '/api/orgaos/49942422000175/contratos/2026/467',
      '/api/orgaos/49942422000175/contratos/2026/467/arquivos',
      '/api/file/1',
    ]);
  });

  it('retries a rate limit or a server error, then gives up', async () => {
    script = [429, 503];
    await expect(
      client(2).getContract(contract.numeroControlePNCP),
    ).resolves.toBeDefined();
    expect(requests).toHaveLength(3);

    script = [500, 500];
    await expect(
      client(1).getContract(contract.numeroControlePNCP),
    ).rejects.toThrow(/PNCP 500/);
  });

  it('does not retry a client error', async () => {
    script = [404];
    await expect(
      client(3).getContract(contract.numeroControlePNCP),
    ).rejects.toThrow(/PNCP 404/);
    expect(requests).toHaveLength(1);
  });

  it('retries when the connection drops', async () => {
    let calls = 0;
    const flaky = createPncpClient({
      apiUrl: `${baseUrl}/api`,
      maxRetries: 1,
      sleep: async () => {},
      fetchFn: (async (...args: Parameters<typeof fetch>) => {
        calls++;
        if (calls === 1) throw new TypeError('fetch failed');
        return fetch(...args);
      }) as typeof fetch,
    });
    await expect(
      flaky.getContract(contract.numeroControlePNCP),
    ).resolves.toBeDefined();
    expect(calls).toBe(2);
  });
});
