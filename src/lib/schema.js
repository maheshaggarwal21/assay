// Schema inference: given the normalized dataset from ingest.js, work out what
// each column IS — its type, format, nullability, cardinality, and ranges.
//
// Two-step design:
//   1. classifyValue(v)  — the most-specific type of ONE value
//   2. inferColumn(...)  — resolve a whole column from its value types
//
// Resolution rules (deliberate calls):
//   - integer ⊂ number: a column of ints + floats resolves to `number`.
//   - Anything genuinely mixed (e.g. numbers + words) resolves to `string`
//     with `mixed: true` — the honest answer, and a quality flag for M4.
//   - Leading-zero numerics ("007", "02115") are NOT numbers — they are codes
//     (zip codes, ids) and stay strings. Parsing them as numbers loses data.
//   - Empty strings are excluded from typing (they say nothing about the type)
//     but tracked separately (`emptyCount`) for completeness reporting.
//
// Deterministic, dependency-free. String-shape checks only — no Date.parse
// (it accepts garbage), no Number() coercion (it accepts "" and "0x1A").

import { cellString } from './ingest.js';

// Most-specific first; a column's resolved type is decided by RESOLUTION below.
export const TYPES = ['boolean', 'integer', 'number', 'uuid', 'email', 'url', 'datetime', 'date', 'string'];

const BOOL_SET = new Set(['true', 'false', 'yes', 'no']); // NOT 0/1 — those are integers
const INTEGER_RE = /^[+-]?(0|[1-9]\d*)$/; // leading zeros disallowed: "007" is a code, not 7
const NUMBER_RE = /^[+-]?((0|[1-9]\d*)(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const URL_RE = /^https?:\/\/[^\s]+$/i;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]; // Feb 29 allowed always (cheap + safe)

function isValidYmd(y, m, d) {
  if (m < 1 || m > 12) return false;
  if (d < 1 || d > DAYS_IN_MONTH[m - 1]) return false;
  return true;
}

// The most-specific type of one value. `v` is a raw cell (string|number|boolean|null).
// Returns null for null/undefined and for empty strings (they carry no type signal).
export function classifyValue(v) {
  if (v === null || v === undefined) return null;

  // native JSON types keep their identity
  if (typeof v === 'boolean') return 'boolean';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';

  const s = String(v).trim();
  if (s === '') return null; // empty string: tracked as emptiness, not typed

  const lower = s.toLowerCase();
  if (BOOL_SET.has(lower)) return 'boolean';
  if (INTEGER_RE.test(s)) return 'integer';
  if (NUMBER_RE.test(s)) return 'number';
  if (UUID_RE.test(s)) return 'uuid';
  if (EMAIL_RE.test(s)) return 'email';
  if (URL_RE.test(s)) return 'url';

  const dt = s.match(DATETIME_RE);
  if (dt && isValidYmd(+dt[1], +dt[2], +dt[3])) return 'datetime';
  const d = s.match(DATE_RE);
  if (d && isValidYmd(+d[1], +d[2], +d[3])) return 'date';

  return 'string';
}

// Resolve a set of observed value-types to one column type.
// Exported for testability.
export function resolveType(typeCounts) {
  const present = Object.keys(typeCounts).filter((t) => typeCounts[t] > 0);
  if (present.length === 0) return { type: 'unknown', mixed: false };
  if (present.length === 1) return { type: present[0], mixed: false };
  // integers collapse into a number column
  if (present.length === 2 && present.includes('integer') && present.includes('number')) {
    return { type: 'number', mixed: false };
  }
  // genuinely mixed — string is the only honest container; flag it for M4
  return { type: 'string', mixed: true };
}

const MAX_SAMPLES = 3;
const MAX_DISTINCT_TRACKED = 10000; // stop counting past this; report "10000+"

export function inferColumn(name, rows) {
  const typeCounts = {};
  const distinct = new Set();
  const samples = [];
  let nullCount = 0;
  let emptyCount = 0;
  let presentCount = 0; // typed values (non-null, non-empty)

  // numeric range
  let min = null, max = null;
  // string/temporal range (lexicographic works for ISO dates)
  let minStr = null, maxStr = null;
  let minLen = null, maxLen = null;

  for (const row of rows) {
    const v = row[name];
    if (v === null || v === undefined) { nullCount++; continue; }
    const t = classifyValue(v);
    if (t === null) { emptyCount++; continue; } // empty string

    presentCount++;
    typeCounts[t] = (typeCounts[t] || 0) + 1;

    const s = cellString(v);
    if (distinct.size <= MAX_DISTINCT_TRACKED) distinct.add(s);
    if (samples.length < MAX_SAMPLES && !samples.includes(s)) samples.push(s);

    if (t === 'integer' || t === 'number') {
      const num = typeof v === 'number' ? v : Number(s);
      if (min === null || num < min) min = num;
      if (max === null || num > max) max = num;
    } else {
      if (minStr === null || s < minStr) minStr = s;
      if (maxStr === null || s > maxStr) maxStr = s;
      if (minLen === null || s.length < minLen) minLen = s.length;
      if (maxLen === null || s.length > maxLen) maxLen = s.length;
    }
  }

  const { type, mixed } = resolveType(typeCounts);
  const distinctCount = distinct.size;
  const capped = distinctCount > MAX_DISTINCT_TRACKED;

  const col = {
    name,
    type,
    mixed,
    typeCounts,
    nullable: nullCount > 0,
    nullCount,
    emptyCount,
    presentCount,
    distinctCount: capped ? MAX_DISTINCT_TRACKED : distinctCount,
    distinctCapped: capped,
    unique: !capped && presentCount > 0 && distinctCount === presentCount,
    constant: presentCount > 0 && distinctCount === 1,
    samples
  };

  if (type === 'integer' || type === 'number') {
    col.range = { min, max };
  } else if (type === 'date' || type === 'datetime') {
    col.range = { min: minStr, max: maxStr }; // ISO strings order lexicographically
  } else if (presentCount > 0 && minLen !== null) {
    col.length = { min: minLen, max: maxLen };
  }
  return col;
}

// The full schema for a dataset (as returned by loadDataset).
export function inferSchema(ds) {
  return {
    source: ds.source,
    rowCount: ds.rowCount,
    columns: ds.columns.map((c) => inferColumn(c, ds.rows))
  };
}
