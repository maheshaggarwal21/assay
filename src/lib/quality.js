// Data-quality report: score a dataset across four dimensions and surface the
// concrete issues behind each number. Built ON the schema inference (M2) — the
// inferred column types define what "valid" means.
//
//   completeness — how filled each column is (nulls + empty strings count against)
//   validity     — values that disagree with their column's dominant type
//                  (the MIXED drift flag, quantified)
//   uniqueness   — duplicate full rows; also names candidate keys
//   consistency  — leading/trailing whitespace, case-variants of the same value
//
// Numeric outliers (IQR fences) are reported as WATCH items but do NOT lower
// the score — an outlier is a fact to check, not automatically an error.
//
// Scores are plain ratios scaled to 0–100, overall = mean of the four scored
// dimensions. Deterministic and explainable — every point lost maps to a row.

import { cellString } from './ingest.js';
import { inferColumn } from './schema.js';

const OUTLIER_MIN_VALUES = 8; // IQR fences are meaningless on tiny samples
const OUTLIER_IQR_FACTOR = 1.5;

// Linear-interpolation quartile over a sorted numeric array.
export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function iqrOutliers(values) {
  if (values.length < OUTLIER_MIN_VALUES) return { outliers: [], fences: null };
  const sorted = [...values].sort((a, b) => a - b);
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);
  const iqr = q3 - q1;
  const lo = q1 - OUTLIER_IQR_FACTOR * iqr;
  const hi = q3 + OUTLIER_IQR_FACTOR * iqr;
  return { outliers: values.filter((v) => v < lo || v > hi), fences: { lo, hi } };
}

const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 100); // one decimal

export function assessQuality(ds) {
  const issues = [];
  const columns = [];

  let fillSum = 0;
  let validSum = 0;
  let presentSum = 0;
  let inconsistentSum = 0;

  for (const name of ds.columns) {
    const col = inferColumn(name, ds.rows);
    const detail = { name, type: col.type };

    // completeness
    const missing = col.nullCount + col.emptyCount;
    detail.fillRate = pct(col.presentCount, ds.rowCount);
    fillSum += ds.rowCount ? col.presentCount / ds.rowCount : 1;
    if (missing > 0) {
      issues.push({ dimension: 'completeness', column: name, count: missing, detail: `${missing} missing (${col.nullCount} null, ${col.emptyCount} empty)` });
    }

    // validity: in a MIXED column, everything outside the dominant type is suspect
    let invalid = 0;
    if (col.mixed) {
      const dominant = Object.entries(col.typeCounts).sort((a, b) => b[1] - a[1])[0];
      invalid = col.presentCount - dominant[1];
      detail.dominantType = dominant[0];
      detail.invalidCount = invalid;
      issues.push({ dimension: 'validity', column: name, count: invalid, detail: `${invalid} value(s) not ${dominant[0]} (types: ${Object.entries(col.typeCounts).map(([t, n]) => `${t}:${n}`).join(' ')})` });
    }
    validSum += col.presentCount - invalid;
    presentSum += col.presentCount;

    // consistency: whitespace + case-variants
    let trimCount = 0;
    const byLower = new Map();
    for (const row of ds.rows) {
      const s = cellString(row[name]);
      if (s === null || s === '') continue;
      if (s !== s.trim()) trimCount++;
      if (typeof row[name] === 'string') {
        const k = s.trim().toLowerCase();
        if (!byLower.has(k)) byLower.set(k, new Set());
        byLower.get(k).add(s.trim());
      }
    }
    const caseGroups = [...byLower.values()].filter((set) => set.size > 1);
    const caseCount = caseGroups.reduce((n, set) => n + set.size, 0);
    if (trimCount) issues.push({ dimension: 'consistency', column: name, count: trimCount, detail: `${trimCount} value(s) with leading/trailing whitespace` });
    if (caseGroups.length) issues.push({ dimension: 'consistency', column: name, count: caseGroups.length, detail: `${caseGroups.length} value(s) appearing in multiple casings` });
    inconsistentSum += trimCount + caseCount;

    // outliers (WATCH, not scored)
    if ((col.type === 'integer' || col.type === 'number') && col.range) {
      const nums = [];
      for (const row of ds.rows) {
        const v = row[name];
        if (v === null || v === undefined || cellString(v).trim() === '') continue;
        const n = typeof v === 'number' ? v : Number(String(v).trim());
        if (Number.isFinite(n)) nums.push(n);
      }
      const { outliers, fences } = iqrOutliers(nums);
      if (outliers.length) {
        detail.outliers = { count: outliers.length, fences, examples: outliers.slice(0, 3) };
        issues.push({ dimension: 'outliers', column: name, count: outliers.length, detail: `${outliers.length} value(s) outside [${Math.round(fences.lo * 100) / 100} .. ${Math.round(fences.hi * 100) / 100}]` });
      }
    }

    columns.push(detail);
  }

  // uniqueness: duplicate full rows + candidate keys
  const seen = new Map();
  let dupRows = 0;
  for (const row of ds.rows) {
    const key = JSON.stringify(ds.columns.map((c) => row[c] ?? null));
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    if (n > 1) dupRows++;
  }
  if (dupRows) issues.push({ dimension: 'uniqueness', column: null, count: dupRows, detail: `${dupRows} duplicate row(s)` });

  const candidateKeys = [];
  for (const name of ds.columns) {
    const col = inferColumn(name, ds.rows);
    if (col.unique && col.nullCount === 0 && col.emptyCount === 0 && col.presentCount === ds.rowCount && ds.rowCount > 0) {
      candidateKeys.push(name);
    }
  }

  const nCols = ds.columns.length || 1;
  const scores = {
    completeness: Math.round((fillSum / nCols) * 1000) / 10,
    validity: pct(validSum, presentSum),
    uniqueness: pct(ds.rowCount - dupRows, ds.rowCount),
    consistency: pct(Math.max(0, presentSum - inconsistentSum), presentSum)
  };
  const overall = Math.round(((scores.completeness + scores.validity + scores.uniqueness + scores.consistency) / 4) * 10) / 10;

  // biggest problems first
  const DIM_ORDER = ['validity', 'uniqueness', 'completeness', 'consistency', 'outliers'];
  issues.sort((a, b) => DIM_ORDER.indexOf(a.dimension) - DIM_ORDER.indexOf(b.dimension) || b.count - a.count);

  return {
    source: ds.source,
    rowCount: ds.rowCount,
    overall,
    scores,
    duplicateRows: dupRows,
    candidateKeys,
    columns,
    issues
  };
}
