import { loadDataset } from '../lib/ingest.js';

// `assay profile <file>` — the "what am I even looking at" summary: format,
// row/column counts, and how filled each column is. The cheapest first look.
export default async function profile(args) {
  const file = args.find((a) => !a.startsWith('--'));
  if (!file) {
    console.error('assay: usage: assay profile <file>');
    return 1;
  }

  let ds;
  try {
    ds = loadDataset(file);
  } catch (e) {
    console.error(`assay: could not read ${file}: ${e.message}`);
    return 1;
  }

  console.log(`assay profile — ${ds.source.file}  [${ds.source.format}${ds.delimiter ? ` "${ds.delimiter === '\t' ? '\\t' : ds.delimiter}"` : ''}]`);
  console.log(`  rows    : ${ds.rowCount}`);
  console.log(`  columns : ${ds.columnCount}`);

  for (const c of ds.columns) {
    let filled = 0;
    for (const row of ds.rows) {
      const v = row[c];
      if (v !== null && v !== undefined && v !== '') filled++;
    }
    const pct = ds.rowCount ? Math.round((filled / ds.rowCount) * 100) : 0;
    console.log(`    - ${c}  (${pct}% filled)`);
  }

  if (ds.warnings?.length) {
    console.log(`  warnings: ${ds.warnings.length} (e.g. ${ds.warnings[0].type})`);
  }
  return 0;
}
