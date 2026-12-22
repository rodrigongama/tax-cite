import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  CONTRACTS_DIR,
  loadContract,
  nextContractId,
  pickContractFile,
  readManifest,
  sha256,
  toContractSource,
  writeManifest,
} from './contract-sources.js';
import {
  createPncpClient,
  isServiceContract,
  type PncpContract,
} from './pncp-client.js';

// The contract corpus: public service contracts published on PNCP.
//
//   npm run contracts -- discover --from 2026-11-03 --to 2026-11-03 [--pages 2] [--min-value 20000]
//     Lists service contracts with a company and a PDF, for choosing what to add.
//     Writes logs/contract-candidates.json (logs/ is not committed).
//   npm run contracts -- add <PNCP control number> [...more]
//     Downloads the contract PDF to data/contracts/raw/ and adds it to sources.json.
//   npm run contracts -- fetch
//     Downloads any file in sources.json that is missing and checks every SHA-256.

const client = createPncpClient();
const [command, ...args] = process.argv.slice(2);
const today = new Date().toISOString().slice(0, 10);

function option(name: string): string | undefined {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
}

const isPdf = (bytes: Buffer) => bytes.subarray(0, 5).toString() === '%PDF-';

async function discover() {
  const from = option('from');
  const to = option('to') ?? from;
  if (!from || !to) {
    throw new Error('discover needs --from YYYY-MM-DD (and optionally --to)');
  }
  const pages = Number(option('pages') ?? 1);
  const minValue = Number(option('min-value') ?? 20000);

  const contracts: PncpContract[] = [];
  for (let page = 1; page <= pages; page++) {
    const result = await client.listContracts({ from, to, page });
    contracts.push(...result.data);
    console.log(
      `page ${page} of ${result.totalPaginas}: ${result.data.length} contracts`,
    );
    if (page >= result.totalPaginas) break;
  }

  const services = contracts.filter((c) => isServiceContract(c, minValue));
  const candidates = [];
  for (const contract of services) {
    const file = pickContractFile(
      await client.listFiles(contract.numeroControlePNCP),
    );
    if (!file) continue;
    candidates.push({
      control_number: contract.numeroControlePNCP,
      sphere: contract.orgaoEntidade.esferaId,
      uf: contract.unidadeOrgao.ufSigla,
      value: contract.valorGlobal,
      subject: contract.objetoContrato.replace(/\s+/g, ' ').trim(),
      file: file.titulo,
    });
  }

  const out = 'logs/contract-candidates.json';
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(candidates, null, 2)}\n`);
  console.log(
    `${services.length} service contracts, ${candidates.length} with a PDF → ${out}`,
  );
}

async function add(controlNumbers: string[]) {
  if (controlNumbers.length === 0) {
    throw new Error('add needs at least one PNCP control number');
  }
  const manifest = readManifest();
  for (const controlNumber of controlNumbers) {
    if (
      manifest.contracts.some((c) => c.pncp_control_number === controlNumber)
    ) {
      console.log(`${controlNumber} is already in sources.json`);
      continue;
    }
    const contract = await client.getContract(controlNumber);
    const file = pickContractFile(await client.listFiles(controlNumber));
    if (!file) throw new Error(`${controlNumber} has no PDF on PNCP`);
    const bytes = await client.download(file.url);
    if (!isPdf(bytes)) throw new Error(`${file.url} is not a PDF`);

    const source = toContractSource(
      nextContractId(manifest),
      contract,
      file,
      bytes,
      today,
    );
    const path = join(CONTRACTS_DIR, source.file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    manifest.contracts.push(source);
    writeManifest(manifest);
    console.log(
      `${source.id} ${controlNumber} ${(bytes.length / 1024).toFixed(0)} KB`,
    );
  }
}

async function fetchAll() {
  const manifest = readManifest();
  for (const source of manifest.contracts) {
    const path = join(CONTRACTS_DIR, source.file);
    if (!existsSync(path)) {
      const bytes = await client.download(source.file_url);
      if (sha256(bytes) !== source.sha256) {
        throw new Error(
          `${source.id}: the file on PNCP changed since ${source.downloaded_on} (${source.file_url})`,
        );
      }
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
      console.log(`${source.id} downloaded`);
    }
    loadContract(source);
  }
  console.log(`${manifest.contracts.length} contracts, all SHA-256 match`);
}

const commands: Record<string, () => Promise<void>> = {
  discover,
  add: () => add(args.filter((a) => !a.startsWith('--'))),
  fetch: fetchAll,
};

const run = commands[command ?? ''];
if (!run) {
  console.error(
    'Usage: npm run contracts -- discover --from YYYY-MM-DD [--to YYYY-MM-DD] [--pages N] [--min-value N]\n' +
      '       npm run contracts -- add <PNCP control number> [...]\n' +
      '       npm run contracts -- fetch',
  );
  process.exit(1);
}
await run();
