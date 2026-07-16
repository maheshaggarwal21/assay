import { loadDataset } from '../lib/ingest.js';

// `assay report <file>` — everything at once: profile, schema, pii, quality.
// One verdict for "can I trust this file?". Exits 1 if PII is critical.
export default async function report(args) {
  const file = args.find((a) => !a.startsWith('--'));
  if (!file) {
    console.error('assay: usage: assay report <file>');
    return 1;
  }

  // fail fast on an unreadable file before running four sections
  try {
    loadDataset(file);
  } catch (e) {
    console.error(`assay: could not read ${file}: ${e.message}`);
    return 1;
  }

  let worst = 0;
  for (const name of ['profile', 'schema', 'pii', 'quality']) {
    const mod = await import(`./${name}.js`);
    const code = await mod.default([file]);
    if (name === 'pii' && code > worst) worst = code; // only PII criticals gate
    console.log('');
  }
  console.log(worst ? 'assay report: FAIL — critical sensitive data present' : 'assay report: PASS');
  return worst;
}
