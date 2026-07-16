import { loadDataset } from '../lib/ingest.js';
import { assessQuality } from '../lib/quality.js';

// `assay quality <file> [--json] [--min <score>]` — the data-quality report.
// --min N gates a pipeline: exit 1 when the overall score falls below N.
export default async function quality(args) {
  const file = args.find((a) => !a.startsWith('--'));
  const asJson = args.includes('--json');
  const minIdx = args.indexOf('--min');
  const minScore = minIdx !== -1 ? Number(args[minIdx + 1]) : null;
  if (!file || (minIdx !== -1 && !Number.isFinite(minScore))) {
    console.error('assay: usage: assay quality <file> [--json] [--min <score>]');
    return 1;
  }

  let ds;
  try {
    ds = loadDataset(file);
  } catch (e) {
    console.error(`assay: could not read ${file}: ${e.message}`);
    return 1;
  }

  const r = assessQuality(ds);
  const failing = minScore !== null && r.overall < minScore;

  if (asJson) {
    console.log(JSON.stringify(r, null, 2));
    return failing ? 1 : 0;
  }

  console.log(`assay quality — ${r.source.file}  [${r.source.format}]  ${r.rowCount} rows`);
  console.log(`  overall : ${r.overall}/100`);
  console.log(`    completeness ${r.scores.completeness}   validity ${r.scores.validity}   uniqueness ${r.scores.uniqueness}   consistency ${r.scores.consistency}`);
  if (r.candidateKeys.length) console.log(`  keys    : ${r.candidateKeys.join(', ')} (unique + fully filled)`);
  if (r.duplicateRows) console.log(`  dupes   : ${r.duplicateRows} duplicate row(s)`);

  if (r.issues.length) {
    console.log('  issues:');
    for (const i of r.issues) {
      const where = i.column ? `${i.column}: ` : '';
      const tag = i.dimension === 'outliers' ? 'WATCH' : i.dimension.toUpperCase();
      console.log(`    [${tag}] ${where}${i.detail}`);
    }
  } else {
    console.log('  issues  : none found');
  }

  if (failing) console.log(`  RESULT: FAIL (overall ${r.overall} < --min ${minScore})`);
  return failing ? 1 : 0;
}
