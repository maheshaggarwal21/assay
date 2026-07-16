import { loadDataset } from '../lib/ingest.js';
import { scanPii } from '../lib/pii.js';

// `assay pii <file> [--json]` — the sensitive-data report. Exits 1 when any
// CRITICAL finding exists (SSN, card, secret, password/key column), so it can
// gate a pipeline; medium/low findings inform but don't fail.
export default async function pii(args) {
  const file = args.find((a) => !a.startsWith('--'));
  const asJson = args.includes('--json');
  if (!file) {
    console.error('assay: usage: assay pii <file> [--json]');
    return 1;
  }

  let ds;
  try {
    ds = loadDataset(file);
  } catch (e) {
    console.error(`assay: could not read ${file}: ${e.message}`);
    return 1;
  }

  const report = scanPii(ds);
  const failing = report.summary.critical > 0;

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return failing ? 1 : 0;
  }

  console.log(`assay pii — ${report.source.file}  [${report.source.format}]  ${report.rowCount} rows`);
  if (!report.columns.length) {
    console.log('  no personal or sensitive data detected');
    return 0;
  }

  for (const col of report.columns) {
    console.log(`  ${col.name}:`);
    for (const f of col.findings) {
      const rate = f.source === 'content' ? `  ${f.matchCount} match${f.matchCount === 1 ? '' : 'es'} (${Math.round(f.matchRate * 100)}%)` : '  (column name)';
      const sample = f.sample ? `  e.g. ${f.sample}` : '';
      console.log(`    [${f.severity.toUpperCase()}] ${f.type}${rate}  confidence=${f.confidence}${sample}`);
    }
  }
  const s = report.summary;
  console.log(`  summary: ${s.columnsFlagged} column(s) flagged — ${s.critical} critical, ${s.medium} medium, ${s.low} low`);
  if (failing) console.log('  RESULT: FAIL (critical findings present)');
  return failing ? 1 : 0;
}
