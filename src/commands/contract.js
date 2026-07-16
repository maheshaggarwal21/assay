import { writeFileSync } from 'node:fs';
import { loadDataset } from '../lib/ingest.js';
import { emitContract } from '../lib/contract.js';

// `assay contract <file> [--out contract.json]` — emit the enforceable contract
// a known-good file implies (schema + declared PII + quality floor). Prints
// JSON to stdout, or writes it with --out.
export default async function contract(args) {
  const file = args.find((a) => !a.startsWith('--'));
  const outIdx = args.indexOf('--out');
  const outPath = outIdx !== -1 ? args[outIdx + 1] : null;
  if (!file || (outIdx !== -1 && !outPath)) {
    console.error('assay: usage: assay contract <file> [--out <contract.json>]');
    return 1;
  }

  let ds;
  try {
    ds = loadDataset(file);
  } catch (e) {
    console.error(`assay: could not read ${file}: ${e.message}`);
    return 1;
  }

  const c = emitContract(ds);
  const json = JSON.stringify(c, null, 2);
  if (outPath) {
    writeFileSync(outPath, json + '\n');
    console.log(`assay: contract written to ${outPath} (${c.columns.length} columns, ${c.pii.length} PII declaration(s), quality floor ${c.quality.minOverall})`);
  } else {
    console.log(json);
  }
  return 0;
}
