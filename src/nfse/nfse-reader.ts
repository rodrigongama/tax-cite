import { XMLParser } from 'fast-xml-parser';
import type { WITHHELD_TAXES } from '../extraction/contract-schema.js';
import { isValidTaxId } from '../extraction/tax-id.js';

/**
 * Reads an NFS-e of the national standard (Padrão Nacional, namespace
 * http://www.sped.fazenda.gov.br/nfse) into plain data, without a model.
 *
 * The NFS-e is the invoice of a service contract: it says who provided the
 * service to whom, what was charged and what the client withheld. Every value
 * has its own tag in the CGNFS-e layout (Anexo IV, leiaute NFS-e - ADN,
 * v1.00.02, and NT 003 for the IBS and CBS groups of the tax reform), so reading it is
 * parsing and the checks are arithmetic. The XML signature is not verified.
 */

export type WithheldTax = (typeof WITHHELD_TAXES)[number];

export interface NfseParty {
  /** CNPJ or CPF, digits only; null for a foreign party (NIF) or none. */
  taxId: string | null;
  municipalRegistration: string | null;
  name: string | null;
  /** IBGE code of the municipality of the address, when informed. */
  municipalityCode: string | null;
}

export interface NfseWithholding {
  tax: WithheldTax;
  value: number;
}

export interface Nfse {
  /** Chave de acesso, 50 digits (the Id of infNFSe without "NFS"). */
  accessKey: string;
  /** Id of the DPS (the declaration the NFS-e was generated from), without "DPS". */
  dpsId: string;
  number: string | null;
  /** cStat: 100 generated, 101 replacement, 102 court decision, 103 avulsa. */
  status: string | null;
  processedAt: string | null;
  /** tpAmb of the DPS. */
  environment: 'production' | 'homologation' | null;
  /** ambGer: 1 the municipality's own system, 2 Sefin Nacional NFS-e. */
  generator: string | null;
  issuedAt: string | null;
  /** dCompet: the month of the service, as a date. */
  competence: string | null;
  dpsSeries: string | null;
  dpsNumber: string | null;
  /** cLocEmi: IBGE code of the issuing municipality. */
  issuingMunicipality: string | null;
  /** The emitter as the system recorded it, and the provider as declared. */
  issuer: NfseParty;
  provider: NfseParty;
  /** opSimpNac: the provider's standing under Simples Nacional. */
  simplesNacional: 'not_opting' | 'mei' | 'me_epp' | null;
  client: NfseParty | null;
  intermediary: NfseParty | null;
  service: {
    /** cLocPrestacao, IBGE code; null when abroad. */
    placeCode: string | null;
    placeName: string | null;
    /** Where the ISS is due, as the system decided. */
    issMunicipalityCode: string | null;
    issMunicipalityName: string | null;
    /** cTribNac: national service code (LC 116 list item and subitem). */
    nationalCode: string | null;
    nationalDescription: string | null;
    municipalCode: string | null;
    nbs: string | null;
    description: string | null;
  };
  values: {
    /** vServ: price of the service. */
    service: number | null;
    unconditionalDiscount: number | null;
    conditionalDiscount: number | null;
    /** vBC of the ISS. */
    issBase: number | null;
    issRate: number | null;
    iss: number | null;
    /** tpRetISSQN: 1 not withheld, 2 by the client, 3 by the intermediary. */
    issWithheld: boolean | null;
    /** vTotalRet: everything withheld from the payment. */
    totalWithheld: number | null;
    /** vLiq: what the client pays the provider. */
    net: number | null;
  };
  /** Each tax the NFS-e says is withheld, with its value. */
  withholdings: NfseWithholding[];
  pisCofins: {
    cst: string | null;
    base: number | null;
    pisRate: number | null;
    cofinsRate: number | null;
    pis: number | null;
    cofins: number | null;
    /** tpRetPisCofins: 1 withheld, 2 not withheld. */
    withheld: boolean | null;
  } | null;
  /** IBS and CBS (NT 003), when the NFS-e has them. */
  ibsCbs: {
    cst: string | null;
    classification: string | null;
    base: number | null;
    ibsUf: { rate: number | null; value: number | null };
    ibsMun: { rate: number | null; value: number | null };
    ibs: number | null;
    cbs: { rate: number | null; value: number | null };
    /** vTotNF: total with IBS and CBS (equal to vLiq in 2026). */
    invoiceTotal: number | null;
  } | null;
}

type Node = Record<string, unknown>;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  removeNSPrefix: true,
  // Keep values as written: codes such as cTribNac "010701" keep their zeros.
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
});

const isNode = (v: unknown): v is Node =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const child = (node: unknown, name: string): Node | undefined => {
  if (!isNode(node)) return undefined;
  const value = node[name];
  return isNode(value) ? value : undefined;
};

/** Follows a path of child names: path(n, 'valores', 'trib'). */
const path = (node: unknown, ...names: string[]) =>
  names.reduce<Node | undefined>((n, name) => child(n, name), node as Node);

const text = (node: unknown, name: string): string | null => {
  if (!isNode(node)) return null;
  const value = node[name];
  return typeof value === 'string' && value !== '' ? value : null;
};

const decimal = (node: unknown, name: string): number | null => {
  const value = text(node, name);
  if (value === null) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw new Error(`<${name}> is not a number: "${value}"`);
  }
  return n;
};

function readParty(node: Node | undefined, address?: Node): NfseParty | null {
  if (!node) return null;
  return {
    taxId: text(node, 'CNPJ') ?? text(node, 'CPF'),
    municipalRegistration: text(node, 'IM'),
    name: text(node, 'xNome'),
    municipalityCode:
      text(address, 'cMun') ?? text(child(address, 'endNac'), 'cMun'),
  };
}

/** Reads an NFS-e XML of the national standard. Throws if it is not one. */
export function readNfse(xml: string): Nfse {
  const doc = parser.parse(xml) as Node;
  const inf = path(doc, 'NFSe', 'infNFSe');
  if (!inf)
    throw new Error(
      'Not an NFS-e of the national standard: no <infNFSe> found',
    );
  const dps = path(inf, 'DPS', 'infDPS');
  if (!dps) throw new Error('NFS-e without <DPS><infDPS>');

  const emit = child(inf, 'emit');
  const prest = child(dps, 'prest');
  const toma = child(dps, 'toma');
  const serv = child(dps, 'serv');
  const cServ = child(serv, 'cServ');
  const values = child(inf, 'valores');
  const dpsValues = child(dps, 'valores');
  const discounts = child(dpsValues, 'vDescCondIncond');
  const tribMun = path(dpsValues, 'trib', 'tribMun');
  const tribFed = path(dpsValues, 'trib', 'tribFed');
  const piscofins = child(tribFed, 'piscofins');
  const tpAmb = text(dps, 'tpAmb');
  const tpRetIss = text(tribMun, 'tpRetISSQN');
  const tpRetPisCofins = text(piscofins, 'tpRetPisCofins');
  const pisCofinsWithheld =
    tpRetPisCofins === null ? null : tpRetPisCofins === '1';
  const opSimpNac = text(child(prest, 'regTrib'), 'opSimpNac');

  const iss = decimal(values, 'vISSQN');
  const withheld: [WithheldTax, number | null][] = [
    ['ISS', tpRetIss === '2' || tpRetIss === '3' ? iss : null],
    ['INSS', decimal(tribFed, 'vRetCP')],
    ['IRRF', decimal(tribFed, 'vRetIRRF')],
    ['CSLL', decimal(tribFed, 'vRetCSLL')],
    ['PIS', pisCofinsWithheld ? decimal(piscofins, 'vPis') : null],
    ['COFINS', pisCofinsWithheld ? decimal(piscofins, 'vCofins') : null],
  ];

  const reform = child(inf, 'IBSCBS');
  const reformValues = child(reform, 'valores');
  const tot = child(reform, 'totCIBS');
  const gIbs = child(tot, 'gIBS');
  const declared = path(dps, 'IBSCBS', 'valores', 'trib', 'gIBSCBS');

  return {
    accessKey: (text(inf, '@Id') ?? '').replace(/^NFS/, ''),
    dpsId: (text(dps, '@Id') ?? '').replace(/^DPS/, ''),
    number: text(inf, 'nNFSe'),
    status: text(inf, 'cStat'),
    processedAt: text(inf, 'dhProc'),
    environment:
      tpAmb === '1' ? 'production' : tpAmb === '2' ? 'homologation' : null,
    generator: text(inf, 'ambGer'),
    issuedAt: text(dps, 'dhEmi'),
    competence: text(dps, 'dCompet'),
    dpsSeries: text(dps, 'serie'),
    dpsNumber: text(dps, 'nDPS'),
    issuingMunicipality: text(dps, 'cLocEmi'),
    issuer: readParty(emit, child(emit, 'enderNac'))!,
    provider: readParty(prest, child(prest, 'end'))!,
    simplesNacional:
      opSimpNac === '1'
        ? 'not_opting'
        : opSimpNac === '2'
          ? 'mei'
          : opSimpNac === '3'
            ? 'me_epp'
            : null,
    client: readParty(toma, child(toma, 'end')),
    intermediary: readParty(child(dps, 'interm')),
    service: {
      placeCode: text(child(serv, 'locPrest'), 'cLocPrestacao'),
      placeName: text(inf, 'xLocPrestacao'),
      issMunicipalityCode: text(inf, 'cLocIncid'),
      issMunicipalityName: text(inf, 'xLocIncid'),
      nationalCode: text(cServ, 'cTribNac'),
      nationalDescription: text(inf, 'xTribNac'),
      municipalCode: text(cServ, 'cTribMun'),
      nbs: text(cServ, 'cNBS'),
      description: text(cServ, 'xDescServ'),
    },
    values: {
      service: decimal(child(dpsValues, 'vServPrest'), 'vServ'),
      unconditionalDiscount: decimal(discounts, 'vDescIncond'),
      conditionalDiscount: decimal(discounts, 'vDescCond'),
      issBase: decimal(values, 'vBC'),
      issRate: decimal(values, 'pAliqAplic'),
      iss,
      issWithheld: tpRetIss === null ? null : tpRetIss !== '1',
      totalWithheld: decimal(values, 'vTotalRet'),
      net: decimal(values, 'vLiq'),
    },
    withholdings: withheld
      .filter((w): w is [WithheldTax, number] => w[1] !== null && w[1] > 0)
      .map(([tax, value]) => ({ tax, value })),
    pisCofins: piscofins
      ? {
          cst: text(piscofins, 'CST'),
          base: decimal(piscofins, 'vBCPisCofins'),
          pisRate: decimal(piscofins, 'pAliqPis'),
          cofinsRate: decimal(piscofins, 'pAliqCofins'),
          pis: decimal(piscofins, 'vPis'),
          cofins: decimal(piscofins, 'vCofins'),
          withheld: pisCofinsWithheld,
        }
      : null,
    ibsCbs: reform
      ? {
          cst: text(declared, 'CST'),
          classification: text(declared, 'cClassTrib'),
          base: decimal(reformValues, 'vBC'),
          ibsUf: {
            rate: decimal(child(reformValues, 'uf'), 'pAliqEfetUF'),
            value: decimal(child(gIbs, 'gIBSUFTot'), 'vIBSUF'),
          },
          ibsMun: {
            rate: decimal(child(reformValues, 'mun'), 'pAliqEfetMun'),
            value: decimal(child(gIbs, 'gIBSMunTot'), 'vIBSMun'),
          },
          ibs: decimal(gIbs, 'vIBSTot'),
          cbs: {
            rate: decimal(child(reformValues, 'fed'), 'pAliqEfetCBS'),
            value: decimal(child(tot, 'gCBS'), 'vCBS'),
          },
          invoiceTotal: decimal(tot, 'vTotNF'),
        }
      : null,
  };
}

/**
 * Check digit of an access key: modulo 11 over its first 49 characters, each
 * worth its ASCII code minus 48 (so letters of an alphanumeric CNPJ count),
 * weights 2 to 9 from the right; a remainder of 0 or 1 gives 0. The CGNFS-e
 * documents do not spell this out; checked against 8 real keys from 2024 to
 * 2026, CPF and CNPJ issuers, check digits 0, 1, 2 and 6.
 */
export function accessKeyCheckDigit(first49: string): number {
  let sum = 0;
  let weight = 2;
  for (let i = first49.length - 1; i >= 0; i--) {
    sum += (first49.charCodeAt(i) - 48) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
}

const cents = (n: number | null) => (n === null ? null : Math.round(n * 100));
const money = (c: number) => (c / 100).toFixed(2);

/** Value × rate %, compared in cents with one cent of rounding. */
const matchesRate = (base: number, rate: number, value: number) =>
  Math.abs(Math.round(base * rate) - cents(value)!) <= 1;

/**
 * What does not add up in an NFS-e: the access key and the DPS id against the
 * fields they are built from, tax ids, the ISS against its base and rate, the
 * withholdings against vTotalRet, the net value, and IBS and CBS against their
 * base and rates. An empty list means every check passed.
 */
export function nfseProblems(n: Nfse): string[] {
  const problems: string[] = [];
  const issuerId = n.issuer.taxId ?? '';

  // Chave (50): município do endereço do emitente (7), ambiente gerador (1),
  // tipo de inscrição (1: CPF, 2: CNPJ), inscrição (14, letters allowed in an
  // alphanumeric CNPJ), número da NFS-e (13), ano e mês (4), then either a
  // random code of 9 digits or, from NT 009, the DPS series (5) and a random
  // code of 4 letters or digits, and the check digit (1).
  const key = n.accessKey;
  if (!/^\d{9}[0-9A-Z]{14}\d{17}[0-9A-Z]{9}\d$/.test(key)) {
    problems.push(`access key is not 50 valid characters: "${key}"`);
  } else {
    const parts: [string, string | null, string][] = [
      ['municipality', n.issuer.municipalityCode, key.slice(0, 7)],
      ['environment', n.generator, key.slice(7, 8)],
      [
        'registration type',
        issuerId ? (issuerId.length === 11 ? '1' : '2') : null,
        key.slice(8, 9),
      ],
      [
        'issuer CNPJ/CPF',
        issuerId ? issuerId.padStart(14, '0') : null,
        key.slice(9, 23),
      ],
      ['number', n.number?.padStart(13, '0') ?? null, key.slice(23, 36)],
    ];
    for (const [field, value, inKey] of parts) {
      if (value !== null && value !== inKey) {
        problems.push(`access key ${field} is ${inKey}, the XML says ${value}`);
      }
    }
    const series = n.dpsSeries?.padStart(5, '0') ?? null;
    const tail = key.slice(40, 49);
    if (
      !/^\d{9}$/.test(tail) &&
      series !== null &&
      tail.slice(0, 5) !== series
    ) {
      problems.push(
        `access key DPS series is ${tail.slice(0, 5)}, the XML says ${series}`,
      );
    }
    const digit = accessKeyCheckDigit(key.slice(0, 49));
    if (digit !== Number(key[49])) {
      problems.push(
        `access key check digit is ${key[49]}, the first 49 characters give ${digit}`,
      );
    }
    const yearMonths = [n.processedAt, n.issuedAt]
      .filter((d): d is string => d !== null)
      .map((d) => d.slice(2, 4) + d.slice(5, 7));
    if (yearMonths.length > 0 && !yearMonths.includes(key.slice(36, 40))) {
      problems.push(
        `access key year and month is ${key.slice(36, 40)}, the XML dates say ${yearMonths.join(' or ')}`,
      );
    }
  }

  // DPS: município (7), tipo de inscrição (1), inscrição (14), série (5), número (15).
  const providerId = n.provider.taxId ?? '';
  if (!/^\d{8}[0-9A-Z]{14}[0-9A-Z]{5}\d{15}$/.test(n.dpsId)) {
    problems.push(`DPS id is not 42 valid characters: "${n.dpsId}"`);
  } else {
    const parts: [string, string | null, string][] = [
      ['municipality', n.issuingMunicipality, n.dpsId.slice(0, 7)],
      [
        'provider CNPJ/CPF',
        providerId ? providerId.padStart(14, '0') : null,
        n.dpsId.slice(8, 22),
      ],
      ['series', n.dpsSeries?.padStart(5, '0') ?? null, n.dpsId.slice(22, 27)],
      ['number', n.dpsNumber?.padStart(15, '0') ?? null, n.dpsId.slice(27, 42)],
    ];
    for (const [field, value, inId] of parts) {
      if (value !== null && value !== inId) {
        problems.push(`DPS id ${field} is ${inId}, the XML says ${value}`);
      }
    }
  }

  for (const [role, party] of [
    ['issuer', n.issuer],
    ['provider', n.provider],
    ['client', n.client],
    ['intermediary', n.intermediary],
  ] as const) {
    const id = party?.taxId;
    if (id && !isValidTaxId(id)) {
      problems.push(`${role} CNPJ/CPF ${id} fails its check digits`);
    }
  }
  if (!n.issuer.taxId) problems.push('issuer has no CNPJ or CPF');
  if (n.status !== null && !['100', '101', '102', '103'].includes(n.status)) {
    problems.push(`cStat ${n.status} is not a generated NFS-e (100 to 103)`);
  }
  if (
    n.issuer.taxId &&
    n.provider.taxId &&
    n.issuer.taxId !== n.provider.taxId
  ) {
    problems.push(
      `issuer ${n.issuer.taxId} is not the provider ${n.provider.taxId}`,
    );
  }

  const v = n.values;
  if (v.issBase !== null && v.issRate !== null && v.iss !== null) {
    if (!matchesRate(v.issBase, v.issRate, v.iss)) {
      problems.push(`ISS ${v.iss} is not ${v.issBase} × ${v.issRate}%`);
    }
  }

  // vTotalRet = CP + IRRF + CSLL, plus ISS and PIS/COFINS when withheld.
  const listed = n.withholdings.reduce((t, w) => t + cents(w.value)!, 0);
  if (v.totalWithheld !== null && cents(v.totalWithheld) !== listed) {
    problems.push(
      `vTotalRet ${v.totalWithheld} is not the withheld taxes (${money(listed)})`,
    );
  }

  if (v.service !== null && v.net !== null) {
    const net =
      cents(v.service)! -
      (cents(v.unconditionalDiscount) ?? 0) -
      (cents(v.conditionalDiscount) ?? 0) -
      (cents(v.totalWithheld) ?? 0);
    if (net !== cents(v.net)) {
      problems.push(
        `vLiq ${v.net} is not vServ less discounts and withholdings (${money(net)})`,
      );
    }
  }

  const r = n.ibsCbs;
  if (r && r.base !== null) {
    for (const [label, part] of [
      ['IBS UF', r.ibsUf],
      ['IBS Mun', r.ibsMun],
      ['CBS', r.cbs],
    ] as const) {
      if (part.rate !== null && part.value !== null) {
        if (!matchesRate(r.base, part.rate, part.value)) {
          problems.push(
            `${label} ${part.value} is not ${r.base} × ${part.rate}%`,
          );
        }
      }
    }
    if (r.ibs !== null && r.ibsUf.value !== null && r.ibsMun.value !== null) {
      const sum = cents(r.ibsUf.value)! + cents(r.ibsMun.value)!;
      if (sum !== cents(r.ibs)) {
        problems.push(
          `vIBSTot ${r.ibs} is not vIBSUF + vIBSMun (${money(sum)})`,
        );
      }
    }
    // vTotNF is vLiq in 2026 and vLiq + vCBS + vIBSTot from 2027.
    if (r.invoiceTotal !== null && v.net !== null) {
      const net = cents(v.net)!;
      const withTaxes = net + (cents(r.cbs.value) ?? 0) + (cents(r.ibs) ?? 0);
      const total = cents(r.invoiceTotal)!;
      if (total !== net && total !== withTaxes) {
        problems.push(
          `vTotNF ${r.invoiceTotal} is neither vLiq (${money(net)}) nor vLiq + CBS + IBS (${money(withTaxes)})`,
        );
      }
    }
  }
  return problems;
}
