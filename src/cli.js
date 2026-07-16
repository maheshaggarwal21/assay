import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const COMMANDS = {
  profile: () => import('./commands/profile.js'),
  schema: () => import('./commands/schema.js'),
  pii: () => import('./commands/pii.js'),
  quality: () => import('./commands/quality.js')
};

const HELP = `assay — vet a dataset before you trust it

Usage: assay <command> <file> [options]

Commands:
  profile   Summarize a dataset: format, row/column counts, per-column fill
            (assay profile <file>)
  schema    Infer each column's type, format, nullability, cardinality, range
            (assay schema <file> [--json])
  pii       Detect personal + secret data (email, phone, SSN, card, IP, keys);
            exits 1 on critical findings (assay pii <file> [--json])
  quality   Score completeness/validity/uniqueness/consistency + outliers
            (assay quality <file> [--json] [--min <score>])
  help      Show this help
  version   Show version

Inputs: .csv / .tsv, .json (array of objects or a single object), .jsonl / .ndjson.
The format is inferred from the extension, or sniffed from the content.
`;

export async function run(argv) {
  const [cmd, ...args] = argv;

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(HELP);
    return 0;
  }

  if (cmd === 'version' || cmd === '--version' || cmd === '-v') {
    const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    console.log(`assay ${pkg.version}`);
    return 0;
  }

  const loader = COMMANDS[cmd];
  if (!loader) {
    console.error(`assay: unknown command "${cmd}" — run "assay help"`);
    return 1;
  }

  const mod = await loader();
  return mod.default(args);
}
