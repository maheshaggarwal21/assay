import { readFileSync } from 'node:fs';
import { loadDataset } from '../lib/ingest.js';
import { checkContract } from '../lib/contract.js';

// `assay check <file> --contract <contract.json> [--json]` — validate a file
// against a contract. Exits 1 on any violation; warnings inform only.
export default async function check(args) {
  const file = args.find((a) => !a.startsWith('--'));
  const asJson = args.includes('--json');
  const cIdx = args.indexOf('--contract');
  const contractPath = cIdx !== -1 ? args[cIdx + 1] : null;
  if (!file || !contractPath) {
    console.error('assay: usage: assay check <file> --contract <contract.json> [--json]');
    return 1;
  }

  let ds, contract;
  try {
    ds = loadDataset(file);
  } catch (e) {
    console.error(`assay: could not read ${file}: ${e.message}`);
    return 1;
  }
  try {
    contract = JSON.parse(readFileSync(contractPath, 'utf8'));
  } catch (e) {
    console.error(`assay: could not read contract ${contractPath}: ${e.message}`);
    return 1;
  }

  const r = checkContract(ds, contract);

  if (asJson) {
    console.log(JSON.stringify(r, null, 2));
    return r.pass ? 0 : 1;
  }

  console.log(`assay check — ${ds.source.file} vs ${contractPath}`);
  for (const v of r.violations) {
    console.log(`  [VIOLATION] ${v.column ? v.column + ': ' : ''}${v.detail}`);
  }
  for (const w of r.warnings) {
    console.log(`  [warning]   ${w.column ? w.column + ': ' : ''}${w.detail}`);
  }
  console.log(`  RESULT: ${r.pass ? 'PASS' : 'FAIL'} — ${r.violations.length} violation(s), ${r.warnings.length} warning(s), quality ${r.overall}`);
  return r.pass ? 0 : 1;
}
