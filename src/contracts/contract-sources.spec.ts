import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  loadContract,
  nextContractId,
  pickContractFile,
  readManifest,
  sha256,
  toContractSource,
  type ContractManifest,
} from './contract-sources.js';
import type { PncpContract, PncpFile } from './pncp-client.js';

const contract = {
  numeroControlePNCP: '49942422000175-2-000467/2026',
  orgaoEntidade: {
    cnpj: '49942422000175',
    razaoSocial: 'Secretaria do Turismo',
    esferaId: 'M',
  },
  unidadeOrgao: { ufSigla: 'TO', municipioNome: 'Palmas' },
  nomeRazaoSocialFornecedor: 'Fornecedor Ltda',
  objetoContrato: 'Show artístico\nno Centro   de Convenções',
} as PncpContract;

const file = (tipo: string, n: number): PncpFile => ({
  sequencialDocumento: n,
  tipoDocumentoNome: tipo,
  titulo: `doc-${n}`,
  url: `https://pncp.test/arquivos/${n}`,
});

describe('contract sources', () => {
  it('numbers the next contract after the highest id', () => {
    const manifest = {
      contracts: [{ id: 'c01' }, { id: 'c09' }],
    } as ContractManifest;
    expect(nextContractId(manifest)).toBe('c10');
    expect(nextContractId({ description: '', contracts: [] })).toBe('c01');
  });

  it('prefers the file PNCP labels as the contract, whatever its title', () => {
    expect(
      pickContractFile([file('Outros Documentos', 1), file('Contrato', 2)])
        ?.sequencialDocumento,
    ).toBe(2);
    expect(
      pickContractFile([file('Outros Documentos', 1)])?.sequencialDocumento,
    ).toBe(1);
    expect(pickContractFile([])).toBeUndefined();
  });

  it('records where the file came from and its hash', () => {
    const bytes = Buffer.from('%PDF-1.7 fake');
    const source = toContractSource(
      'c07',
      contract,
      file('Contrato', 1),
      bytes,
      '2026-12-22',
    );
    expect(source).toMatchObject({
      id: 'c07',
      file: 'raw/c07.pdf',
      pncp_url: 'https://pncp.gov.br/app/contratos/49942422000175/2026/467',
      sphere: 'municipal',
      pncp_subject: 'Show artístico no Centro de Convenções',
      sha256: sha256(bytes),
      bytes: bytes.length,
    });
  });

  it('refuses a file that changed after it was recorded', () => {
    const dir = mkdtempSync(join(tmpdir(), 'contracts-'));
    mkdirSync(join(dir, 'raw'));
    const source = toContractSource(
      'c01',
      contract,
      file('Contrato', 1),
      Buffer.from('%PDF-a'),
      '2026-12-22',
    );
    writeFileSync(join(dir, 'raw/c01.pdf'), '%PDF-a');
    expect(loadContract(source, dir).toString()).toBe('%PDF-a');
    writeFileSync(join(dir, 'raw/c01.pdf'), '%PDF-b');
    expect(() => loadContract(source, dir)).toThrow(
      /does not match sources.json/,
    );
  });

  it('says how to get a missing file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'contracts-'));
    const source = toContractSource(
      'c01',
      contract,
      file('Contrato', 1),
      Buffer.from('x'),
      '2026-12-22',
    );
    expect(() => loadContract(source, dir)).toThrow(
      /npm run contracts -- fetch/,
    );
  });

  it('keeps the committed manifest valid and its ids unique', () => {
    const { contracts } = readManifest();
    expect(new Set(contracts.map((c) => c.id)).size).toBe(contracts.length);
    expect(new Set(contracts.map((c) => c.pncp_control_number)).size).toBe(
      contracts.length,
    );
  });
});
