// Ingest core: read a data file (CSV/TSV, JSON, JSONL) into ONE normalized
// shape the rest of assay reads:
//
//   { format, columns: string[], rows: Array<Record<string, cell>>, rowCount,
//     columnCount, source: { file, format }, warnings?: [...] }
//
//   cell = string | number | boolean | null
//     - CSV cells are strings (type inference happens later, in M2)
//     - an UNQUOTED empty CSV field is null (missing); a QUOTED "" is "" (present-but-empty)
//     - JSON/JSONL keep native primitives; nested objects/arrays are JSON-stringified
//
// Deterministic and dependency-free. No network, no eval.

import { readFileSync } from 'node:fs';
import path from 'node:path';

export const FORMATS = ['csv', 'json', 'jsonl'];
const DELIMITERS = [',', ';', '\t', '|'];

// Strip a leading UTF-8 byte-order mark if present (Excel loves to add one).
function stripBom(s) {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

// --- format + delimiter detection --------------------------------------------

export function detectFormat(filePath, text) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.csv' || ext === '.tsv') return 'csv';
  if (ext === '.json') return 'json';
  if (ext === '.jsonl' || ext === '.ndjson') return 'jsonl';

  // no telling extension — sniff the content
  const t = stripBom(text).trimStart();
  if (t.startsWith('[')) return 'json';
  if (t.startsWith('{')) {
    const lines = t.split(/\r?\n/).filter((l) => l.trim());
    // several standalone {…} lines = JSONL; one object (maybe pretty-printed) = JSON
    if (lines.length > 1 && lines.every((l) => l.trim().startsWith('{'))) return 'jsonl';
    return 'json';
  }
  return 'csv';
}

export function detectDelimiter(text) {
  const line = text.split(/\r?\n/).find((l) => l.trim().length) || '';
  let best = ',';
  let bestCount = -1;
  for (const d of DELIMITERS) {
    const count = line.split(d).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = d;
    }
  }
  return best;
}

// --- CSV ----------------------------------------------------------------------

// RFC-4180-ish tokenizer: handles quoted fields, escaped quotes (""), embedded
// delimiters and newlines, and CRLF. Each field carries whether it was quoted,
// so a quoted "" can be told apart from a truly empty field.
export function tokenizeCsv(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let fieldQuoted = false;
  const n = text.length;

  const endField = () => { row.push({ value: field, quoted: fieldQuoted }); field = ''; fieldQuoted = false; };
  const endRow = () => { endField(); rows.push(row); row = []; };

  for (let i = 0; i < n; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; continue; } // escaped quote
        inQuotes = false;
        continue;
      }
      field += c;
      continue;
    }
    if (c === '"') { inQuotes = true; fieldQuoted = true; continue; }
    if (c === delimiter) { endField(); continue; }
    if (c === '\r') continue;
    if (c === '\n') { endRow(); continue; }
    field += c;
  }
  // flush a trailing field/row when the file doesn't end in a newline
  if (field.length > 0 || row.length > 0) endRow();
  return rows;
}

export function parseCsv(text, opts = {}) {
  const delimiter = opts.delimiter || detectDelimiter(text);
  const tokens = tokenizeCsv(text, delimiter)
    // drop truly blank lines (a single empty unquoted field)
    .filter((r) => !(r.length === 1 && r[0].value === '' && !r[0].quoted));

  if (!tokens.length) return { format: 'csv', delimiter, columns: [], rows: [], warnings: [] };

  const header = tokens[0].map((f, idx) => (f.value.trim() || `column_${idx + 1}`));
  const rows = [];
  const warnings = [];

  for (let r = 1; r < tokens.length; r++) {
    const cells = tokens[r];
    const obj = {};
    for (let c = 0; c < header.length; c++) {
      const cell = cells[c];
      if (cell === undefined) { obj[header[c]] = null; continue; }
      obj[header[c]] = (cell.value === '' && !cell.quoted) ? null : cell.value;
    }
    if (cells.length > header.length) {
      warnings.push({ row: r + 1, type: 'ragged-row', extraFields: cells.length - header.length });
    }
    rows.push(obj);
  }
  return { format: 'csv', delimiter, columns: header, rows, warnings };
}

// --- JSON / JSONL -------------------------------------------------------------

function normalizeValue(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'object') return JSON.stringify(v); // nested object/array -> string for v1
  return v; // string | number | boolean
}

function recordsToDataset(records, format) {
  const columns = [];
  const seen = new Set();
  const rows = [];
  for (const rec of records) {
    if (rec !== null && typeof rec === 'object' && !Array.isArray(rec)) {
      const obj = {};
      for (const k of Object.keys(rec)) {
        if (!seen.has(k)) { seen.add(k); columns.push(k); }
        obj[k] = normalizeValue(rec[k]);
      }
      rows.push(obj);
    } else {
      // a primitive or array record becomes a single 'value' column
      if (!seen.has('value')) { seen.add('value'); columns.push('value'); }
      rows.push({ value: normalizeValue(rec) });
    }
  }
  return { format, columns, rows, warnings: [] };
}

export function parseJson(text) {
  const data = JSON.parse(text);
  const records = Array.isArray(data) ? data : [data];
  return recordsToDataset(records, 'json');
}

export function parseJsonl(text) {
  const records = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln) continue;
    try {
      records.push(JSON.parse(ln));
    } catch (e) {
      throw new Error(`invalid JSON on line ${i + 1}: ${e.message}`);
    }
  }
  return recordsToDataset(records, 'jsonl');
}

// --- public entry -------------------------------------------------------------

// A cell as a string (or null). Everything downstream that inspects text uses this.
export function cellString(v) {
  if (v === null || v === undefined) return null;
  return typeof v === 'string' ? v : String(v);
}

export function loadDataset(filePath, opts = {}) {
  const text = stripBom(readFileSync(filePath, 'utf8')); // strip BOM
  const format = opts.format || detectFormat(filePath, text);

  let ds;
  if (format === 'csv') ds = parseCsv(text, opts);
  else if (format === 'json') ds = parseJson(text);
  else if (format === 'jsonl') ds = parseJsonl(text);
  else throw new Error(`unsupported format "${format}"`);

  ds.rowCount = ds.rows.length;
  ds.columnCount = ds.columns.length;
  ds.source = { file: path.basename(filePath), format };
  return ds;
}
