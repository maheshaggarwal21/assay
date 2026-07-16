import { loadDataset } from '../lib/ingest.js';
import { inferSchema } from '../lib/schema.js';

// `assay schema <file> [--json]` — what each column IS: type, nullability,
// cardinality, range. The inferred shape a consumer can code against.
export default async function schema(args) {
  const file = args.find((a) => !a.startsWith('--'));
  const asJson = args.includes('--json');
  if (!file) {
    console.error('assay: usage: assay schema <file> [--json]');
    return 1;
  }

  let ds;
  try {
    ds = loadDataset(file);
  } catch (e) {
    console.error(`assay: could not read ${file}: ${e.message}`);
    return 1;
  }

  const s = inferSchema(ds);

  if (asJson) {
    console.log(JSON.stringify(s, null, 2));
    return 0;
  }

  console.log(`assay schema — ${s.source.file}  [${s.source.format}]  ${s.rowCount} rows`);
  for (const col of s.columns) {
    const flags = [];
    if (col.nullable) flags.push(`nullable (${col.nullCount} null)`);
    if (col.emptyCount) flags.push(`${col.emptyCount} empty`);
    if (col.unique) flags.push('unique');
    if (col.constant) flags.push('constant');
    if (col.mixed) flags.push(`MIXED ${Object.entries(col.typeCounts).map(([t, n]) => `${t}:${n}`).join(' ')}`);

    let range = '';
    if (col.range) range = `  [${col.range.min} .. ${col.range.max}]`;
    else if (col.length && col.length.min !== col.length.max) range = `  [len ${col.length.min}-${col.length.max}]`;

    const distinct = col.distinctCapped ? `${col.distinctCount}+` : col.distinctCount;
    console.log(`  ${col.name} : ${col.type}${range}`);
    console.log(`      distinct=${distinct}${flags.length ? '  ' + flags.join(', ') : ''}`);
  }
  return 0;
}
