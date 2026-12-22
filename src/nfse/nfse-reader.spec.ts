import { describe, expect, it } from 'vitest';
import { accessKeyCheckDigit, nfseProblems, readNfse } from './nfse-reader.js';

// An NFS-e built for the test: a service of R$ 10,000.00 with ISS withheld by
// the client and the federal withholdings of a public contract (INSS, IRRF,
// CSLL, PIS and COFINS), IBS and CBS at the 2026 rates. Check-digit-valid
// numbers that belong to no one.
interface Values {
  vServ: string;
  vBC: string;
  pAliqAplic: string;
  vISSQN: string;
  tpRetISSQN: string;
  vRetCP: string;
  vRetIRRF: string;
  vRetCSLL: string;
  vPis: string;
  vCofins: string;
  vTotalRet: string;
  vLiq: string;
  ibsBase: string;
  vIBSUF: string;
  vIBSMun: string;
  vIBSTot: string;
  vCBS: string;
  vTotNF: string;
  tpRetPisCofins: string;
  cStat: string;
}

const VALUES: Values = {
  vServ: '10000.00',
  vBC: '10000.00',
  pAliqAplic: '5.00',
  vISSQN: '500.00',
  tpRetISSQN: '2',
  vRetCP: '1100.00',
  vRetIRRF: '150.00',
  vRetCSLL: '100.00',
  vPis: '65.00',
  vCofins: '300.00',
  vTotalRet: '2215.00',
  vLiq: '7785.00',
  ibsBase: '9135.00',
  vIBSUF: '9.14',
  vIBSMun: '0.00',
  vIBSTot: '9.14',
  vCBS: '82.22',
  vTotNF: '7785.00',
  tpRetPisCofins: '1',
  cStat: '100',
};

interface Options {
  provider: string;
  client: string;
  number: string;
  series: string;
  dpsNumber: string;
  values: Values;
  key?: string;
  reform: boolean;
  /** The key format of NT 009: DPS series and a 4-character code. */
  nt009?: boolean;
}

const defaults = (): Options => ({
  provider: '11222333000181',
  client: '11444777000161',
  number: '42',
  series: '1',
  dpsNumber: '42',
  values: { ...VALUES },
  reform: true,
});

function buildXml(o: Options = defaults()): string {
  const v = o.values;
  const first49 =
    '3550308' +
    '2' +
    (o.provider.length === 11 ? '1' : '2') +
    o.provider.padStart(14, '0') +
    o.number.padStart(13, '0') +
    '2611' +
    (o.nt009 ? o.series.padStart(5, '0') + 'A1B2' : '123456789');
  const key = o.key ?? first49 + String(accessKeyCheckDigit(first49));
  const dpsId =
    '3550308' +
    '2' +
    o.provider.padStart(14, '0') +
    o.series.padStart(5, '0') +
    o.dpsNumber.padStart(15, '0');
  const reform = o.reform
    ? `
    <IBSCBS>
      <cLocalidadeIncid>3550308</cLocalidadeIncid>
      <xLocalidadeIncid>São Paulo</xLocalidadeIncid>
      <valores>
        <vBC>${v.ibsBase}</vBC>
        <uf><pIBSUF>0.10</pIBSUF><pAliqEfetUF>0.10</pAliqEfetUF></uf>
        <mun><pIBSMun>0.00</pIBSMun><pAliqEfetMun>0.00</pAliqEfetMun></mun>
        <fed><pCBS>0.90</pCBS><pAliqEfetCBS>0.90</pAliqEfetCBS></fed>
      </valores>
      <totCIBS>
        <vTotNF>${v.vTotNF}</vTotNF>
        <gIBS>
          <vIBSTot>${v.vIBSTot}</vIBSTot>
          <gIBSUFTot><vDifUF>0.00</vDifUF><vIBSUF>${v.vIBSUF}</vIBSUF></gIBSUFTot>
          <gIBSMunTot><vDifMun>0.00</vDifMun><vIBSMun>${v.vIBSMun}</vIBSMun></gIBSMunTot>
        </gIBS>
        <gCBS><vDifCBS>0.00</vDifCBS><vCBS>${v.vCBS}</vCBS></gCBS>
      </totCIBS>
    </IBSCBS>`
    : '';
  const declared = o.reform
    ? `
        <IBSCBS>
          <finNFSe>0</finNFSe>
          <indFinal>0</indFinal>
          <cIndOp>030101</cIndOp>
          <indPessoas>0</indPessoas>
          <valores><trib><gIBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib></gIBSCBS></trib></valores>
        </IBSCBS>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01">
  <infNFSe Id="NFS${key}">
    <xLocEmi>São Paulo</xLocEmi>
    <xLocPrestacao>Campinas</xLocPrestacao>
    <nNFSe>${o.number}</nNFSe>
    <cLocIncid>3509502</cLocIncid>
    <xLocIncid>Campinas</xLocIncid>
    <xTribNac>Suporte técnico em informática</xTribNac>
    <verAplic>1.0</verAplic>
    <ambGer>2</ambGer>
    <tpEmis>1</tpEmis>
    <cStat>${v.cStat}</cStat>
    <dhProc>2026-11-10T09:00:00-03:00</dhProc>
    <nDFSe>1</nDFSe>
    <emit>
      <CNPJ>${o.provider}</CNPJ>
      <IM>12345</IM>
      <xNome>PRESTADORA DE SERVICOS LTDA</xNome>
      <enderNac><xLgr>RUA UM</xLgr><nro>1</nro><xBairro>CENTRO</xBairro><cMun>3550308</cMun><UF>SP</UF><CEP>01001000</CEP></enderNac>
    </emit>
    <valores>
      <vBC>${v.vBC}</vBC>
      <pAliqAplic>${v.pAliqAplic}</pAliqAplic>
      <vISSQN>${v.vISSQN}</vISSQN>
      <vTotalRet>${v.vTotalRet}</vTotalRet>
      <vLiq>${v.vLiq}</vLiq>
    </valores>${reform}
    <DPS versao="1.01">
      <infDPS Id="DPS${dpsId}">
        <tpAmb>2</tpAmb>
        <dhEmi>2026-11-10T08:55:00-03:00</dhEmi>
        <verAplic>1.0</verAplic>
        <serie>${o.series}</serie>
        <nDPS>${o.dpsNumber}</nDPS>
        <dCompet>2026-11-01</dCompet>
        <tpEmit>1</tpEmit>
        <cLocEmi>3550308</cLocEmi>
        <prest>
          <CNPJ>${o.provider}</CNPJ>
          <regTrib><opSimpNac>1</opSimpNac><regEspTrib>0</regEspTrib></regTrib>
        </prest>
        <toma>
          <CNPJ>${o.client}</CNPJ>
          <xNome>ORGAO PUBLICO CONTRATANTE</xNome>
          <end><endNac><cMun>3509502</cMun><CEP>13015000</CEP></endNac><xLgr>AV DOIS</xLgr><nro>2</nro><xBairro>CENTRO</xBairro></end>
        </toma>
        <serv>
          <locPrest><cLocPrestacao>3509502</cLocPrestacao></locPrest>
          <cServ><cTribNac>010701</cTribNac><xDescServ>Suporte técnico mensal, contrato 315/2026</xDescServ><cNBS>115013000</cNBS></cServ>
        </serv>
        <valores>
          <vServPrest><vServ>${v.vServ}</vServ></vServPrest>
          <trib>
            <tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>${v.tpRetISSQN}</tpRetISSQN></tribMun>
            <tribFed>
              <piscofins><CST>01</CST><vBCPisCofins>${v.vServ}</vBCPisCofins><pAliqPis>0.65</pAliqPis><pAliqCofins>3.00</pAliqCofins><vPis>${v.vPis}</vPis><vCofins>${v.vCofins}</vCofins><tpRetPisCofins>${v.tpRetPisCofins}</tpRetPisCofins></piscofins>
              <vRetCP>${v.vRetCP}</vRetCP>
              <vRetIRRF>${v.vRetIRRF}</vRetIRRF>
              <vRetCSLL>${v.vRetCSLL}</vRetCSLL>
            </tribFed>
            <totTrib><indTotTrib>0</indTotTrib></totTrib>
          </trib>
        </valores>${declared}
      </infDPS>
    </DPS>
  </infNFSe>
</NFSe>`;
}

describe('accessKeyCheckDigit', () => {
  it('is modulo 11 over the first 49 characters, letters as ASCII minus 48', () => {
    expect(accessKeyCheckDigit('0'.repeat(49))).toBe(0);
    // Weights 2 to 9 from the right: 1 × 2 = 2, 11 - 2 = 9.
    expect(accessKeyCheckDigit('0'.repeat(48) + '1')).toBe(9);
    // "A" is worth 17: 17 × 2 = 34, 34 % 11 = 1, so 0.
    expect(accessKeyCheckDigit('0'.repeat(48) + 'A')).toBe(0);
  });
});

describe('readNfse', () => {
  const nfse = readNfse(buildXml());

  it('reads the key, the DPS and the parties', () => {
    expect(nfse.accessKey).toHaveLength(50);
    expect(nfse.dpsId).toHaveLength(42);
    expect(nfse).toMatchObject({
      number: '42',
      status: '100',
      environment: 'homologation',
      competence: '2026-11-01',
      issuer: { taxId: '11222333000181', municipalityCode: '3550308' },
      provider: { taxId: '11222333000181' },
      simplesNacional: 'not_opting',
      client: { taxId: '11444777000161', municipalityCode: '3509502' },
      intermediary: null,
    });
  });

  it('reads the service, keeping codes as written', () => {
    expect(nfse.service).toMatchObject({
      placeCode: '3509502',
      issMunicipalityCode: '3509502',
      nationalCode: '010701',
      nbs: '115013000',
      description: 'Suporte técnico mensal, contrato 315/2026',
    });
  });

  it('reads the values and lists the withheld taxes', () => {
    expect(nfse.values).toMatchObject({
      service: 10000,
      issRate: 5,
      iss: 500,
      issWithheld: true,
      totalWithheld: 2215,
      net: 7785,
    });
    expect(nfse.withholdings).toEqual([
      { tax: 'ISS', value: 500 },
      { tax: 'INSS', value: 1100 },
      { tax: 'IRRF', value: 150 },
      { tax: 'CSLL', value: 100 },
      { tax: 'PIS', value: 65 },
      { tax: 'COFINS', value: 300 },
    ]);
    expect(nfse.pisCofins).toMatchObject({
      cst: '01',
      pis: 65,
      cofins: 300,
      withheld: true,
    });
  });

  it('does not list the ISS when the provider pays it', () => {
    const o = defaults();
    o.values.tpRetISSQN = '1';
    o.values.vTotalRet = '1715.00';
    o.values.vLiq = '8285.00';
    o.values.vTotNF = '8285.00';
    const n = readNfse(buildXml(o));
    expect(n.values.issWithheld).toBe(false);
    expect(n.withholdings.map((w) => w.tax)).toEqual([
      'INSS',
      'IRRF',
      'CSLL',
      'PIS',
      'COFINS',
    ]);
    expect(nfseProblems(n)).toEqual([]);
  });

  it('leaves PIS and COFINS out when they are not withheld', () => {
    const o = defaults();
    o.values.tpRetPisCofins = '2';
    o.values.vTotalRet = '1850.00';
    o.values.vLiq = '8150.00';
    o.values.vTotNF = '8150.00';
    const n = readNfse(buildXml(o));
    expect(n.pisCofins?.withheld).toBe(false);
    expect(n.withholdings.map((w) => w.tax)).not.toContain('PIS');
    expect(nfseProblems(n)).toEqual([]);
  });

  it('reads IBS and CBS', () => {
    expect(nfse.ibsCbs).toEqual({
      cst: '000',
      classification: '000001',
      base: 9135,
      ibsUf: { rate: 0.1, value: 9.14 },
      ibsMun: { rate: 0, value: 0 },
      ibs: 9.14,
      cbs: { rate: 0.9, value: 82.22 },
      invoiceTotal: 7785,
    });
  });

  it('reads an NFS-e without IBS and CBS', () => {
    const n = readNfse(buildXml({ ...defaults(), reform: false }));
    expect(n.ibsCbs).toBeNull();
    expect(nfseProblems(n)).toEqual([]);
  });

  it('rejects XML that is not an NFS-e of the national standard', () => {
    expect(() => readNfse('<CompNfse><Nfse/></CompNfse>')).toThrow(
      /Not an NFS-e/,
    );
  });
});

describe('nfseProblems', () => {
  it('passes a consistent NFS-e', () => {
    expect(nfseProblems(readNfse(buildXml()))).toEqual([]);
  });

  it('catches an access key and a DPS id that disagree with the XML', () => {
    const o = defaults();
    const n = readNfse(buildXml(o));
    const problems = nfseProblems({ ...n, number: '43', dpsSeries: '2' });
    expect(problems).toContain(
      'access key number is 0000000000042, the XML says 0000000000043',
    );
    expect(problems).toContain('DPS id series is 00001, the XML says 00002');
    expect(nfseProblems(readNfse(buildXml({ ...o, key: '123' })))).toContain(
      'access key is not 50 valid characters: "123"',
    );
  });

  it('catches a wrong check digit in the access key', () => {
    const n = readNfse(buildXml());
    const last = Number(n.accessKey[49]);
    const wrong = n.accessKey.slice(0, 49) + String((last + 1) % 10);
    expect(nfseProblems({ ...n, accessKey: wrong })).toEqual([
      `access key check digit is ${(last + 1) % 10}, the first 49 characters give ${last}`,
    ]);
  });

  it('reads the NT 009 key, with the DPS series and a code with letters', () => {
    const n = readNfse(buildXml({ ...defaults(), nt009: true }));
    expect(n.accessKey.slice(40, 49)).toBe('00001A1B2');
    expect(nfseProblems(n)).toEqual([]);
    expect(nfseProblems({ ...n, dpsSeries: '7' })).toContain(
      'access key DPS series is 00001, the XML says 00007',
    );
  });

  it('accepts an alphanumeric CNPJ in the key and the DPS id', () => {
    const n = readNfse(
      buildXml({ ...defaults(), provider: '12ABC34501DE35', nt009: true }),
    );
    expect(n.provider.taxId).toBe('12ABC34501DE35');
    expect(nfseProblems(n)).toEqual([]);
  });

  it('catches tax ids with wrong check digits', () => {
    const problems = nfseProblems(
      readNfse(buildXml({ ...defaults(), client: '11444777000162' })),
    );
    expect(problems).toEqual([
      'client CNPJ/CPF 11444777000162 fails its check digits',
    ]);
  });

  it('catches an ISS that is not base times rate', () => {
    const o = defaults();
    o.values.pAliqAplic = '2.00';
    expect(nfseProblems(readNfse(buildXml(o)))).toContain(
      'ISS 500 is not 10000 × 2%',
    );
  });

  it('catches withholdings that do not add up to vTotalRet, and a wrong net', () => {
    const o = defaults();
    o.values.vRetIRRF = '160.00';
    const problems = nfseProblems(readNfse(buildXml(o)));
    expect(problems).toContain(
      'vTotalRet 2215 is not the withheld taxes (2225.00)',
    );

    const p = defaults();
    p.values.vLiq = '7800.00';
    p.values.vTotNF = '7800.00';
    expect(nfseProblems(readNfse(buildXml(p)))).toContain(
      'vLiq 7800 is not vServ less discounts and withholdings (7785.00)',
    );
  });

  it('catches IBS and CBS that are not base times rate', () => {
    const o = defaults();
    o.values.vCBS = '91.35';
    o.values.vIBSTot = '9.00';
    const problems = nfseProblems(readNfse(buildXml(o)));
    expect(problems).toContain('CBS 91.35 is not 9135 × 0.9%');
    expect(problems).toContain('vIBSTot 9 is not vIBSUF + vIBSMun (9.14)');
  });

  it('reports a cStat that is not a generated NFS-e', () => {
    const o = defaults();
    o.values.cStat = '999';
    expect(nfseProblems(readNfse(buildXml(o)))).toEqual([
      'cStat 999 is not a generated NFS-e (100 to 103)',
    ]);
  });

  it('accepts vTotNF with IBS and CBS added, as from 2027', () => {
    const o = defaults();
    o.values.vTotNF = '7876.36';
    expect(nfseProblems(readNfse(buildXml(o)))).toEqual([]);
  });
});
