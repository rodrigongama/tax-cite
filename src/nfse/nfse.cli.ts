import { readFileSync } from 'node:fs';
import { nfseProblems, readNfse } from './nfse-reader.js';

// Reads NFS-e XML files of the national standard, without a model.
//
//   npm run nfse -- <file.xml ...> [--json]
//
// Prints what each NFS-e says (parties, service, values, withheld taxes, IBS
// and CBS) and its checks; --json prints the whole reading. Exits with 1 when
// a file has a problem. Files are read locally and sent nowhere.

const args = process.argv.slice(2);
const json = args.includes('--json');
const files = args.filter((a) => !a.startsWith('--'));
if (files.length === 0) {
  console.error('Usage: npm run nfse -- <file.xml ...> [--json]');
  process.exit(2);
}

const brl = (n: number | null) =>
  n === null
    ? '-'
    : n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

let failed = 0;
for (const file of files) {
  const nfse = readNfse(readFileSync(file, 'utf8'));
  const problems = nfseProblems(nfse);
  if (problems.length > 0) failed++;
  if (json) {
    console.log(JSON.stringify({ file, nfse, problems }, null, 2));
    continue;
  }
  const v = nfse.values;
  console.log(`\n${file}`);
  console.log(
    `  NFS-e ${nfse.number}, competence ${nfse.competence}, ${nfse.environment ?? 'unknown environment'}, cStat ${nfse.status}`,
  );
  console.log(`  key ${nfse.accessKey}`);
  console.log(`  provider ${nfse.provider.taxId} ${nfse.issuer.name ?? ''}`);
  if (nfse.client) {
    console.log(
      `  client ${nfse.client.taxId ?? '-'} ${nfse.client.name ?? ''}`,
    );
  }
  console.log(
    `  service ${nfse.service.nationalCode} ${nfse.service.nationalDescription ?? ''}, in ${nfse.service.placeName ?? nfse.service.placeCode ?? '-'}, ISS due in ${nfse.service.issMunicipalityName ?? '-'}`,
  );
  console.log(
    `  value ${brl(v.service)}, ISS ${brl(v.iss)} (${v.issRate ?? '-'}%), withheld ${brl(v.totalWithheld)}, net ${brl(v.net)}`,
  );
  if (nfse.withholdings.length > 0) {
    console.log(
      `  withheld: ${nfse.withholdings.map((w) => `${w.tax} ${brl(w.value)}`).join(', ')}`,
    );
  }
  if (nfse.ibsCbs) {
    console.log(
      `  IBS ${brl(nfse.ibsCbs.ibs)}, CBS ${brl(nfse.ibsCbs.cbs.value)}, total ${brl(nfse.ibsCbs.invoiceTotal)}`,
    );
  }
  console.log(
    problems.length === 0
      ? '  checks: ok'
      : problems.map((p) => `  problem: ${p}`).join('\n'),
  );
}
process.exitCode = failed > 0 ? 1 : 0;
