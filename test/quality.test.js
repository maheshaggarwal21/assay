import test from 'node:test';
import assert from 'node:assert/strict';
import { quantile, iqrOutliers, assessQuality } from '../src/lib/quality.js';

// --- statistics -----------------------------------------------------------------

test('quantile: linear interpolation', () => {
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(quantile([10], 0.25), 10);
  assert.equal(quantile([], 0.5), null);
});

test('iqrOutliers: finds the planted outlier, skips tiny samples', () => {
  const vals = [10, 11, 12, 10, 11, 12, 10, 500];
  const { outliers } = iqrOutliers(vals);
  assert.deepEqual(outliers, [500]);
  // 7 values = below the minimum, no fences computed
  assert.deepEqual(iqrOutliers([1, 2, 3, 4, 5, 6, 100]), { outliers: [], fences: null });
});

// --- assessQuality ----------------------------------------------------------------

const mkDs = (columns, rows) => ({
  source: { file: 't.csv', format: 'csv' },
  rowCount: rows.length,
  columns,
  rows
});

test('perfect dataset scores 100 with no issues', () => {
  const r = assessQuality(mkDs(['id', 'name'], [
    { id: '1', name: 'ada' },
    { id: '2', name: 'grace' }
  ]));
  assert.equal(r.overall, 100);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.candidateKeys, ['id', 'name']);
});

test('completeness: nulls and empties lower the score and are itemized', () => {
  const r = assessQuality(mkDs(['a'], [{ a: 'x' }, { a: null }, { a: '' }, { a: 'y' }]));
  assert.equal(r.scores.completeness, 50);
  const issue = r.issues.find((i) => i.dimension === 'completeness');
  assert.match(issue.detail, /2 missing \(1 null, 1 empty\)/);
});

test('validity: MIXED column quantified against its dominant type', () => {
  const r = assessQuality(mkDs(['d'], [
    { d: '2026-01-01' }, { d: '2026-01-02' }, { d: '2026-01-03' }, { d: 'not-a-date' }
  ]));
  assert.equal(r.scores.validity, 75);
  const issue = r.issues.find((i) => i.dimension === 'validity');
  assert.match(issue.detail, /1 value\(s\) not date/);
});

test('uniqueness: duplicate rows counted, candidate keys exclude non-unique columns', () => {
  const r = assessQuality(mkDs(['id', 'tag'], [
    { id: '1', tag: 'a' },
    { id: '2', tag: 'a' },
    { id: '2', tag: 'a' } // exact duplicate row
  ]));
  assert.equal(r.duplicateRows, 1);
  assert.deepEqual(r.candidateKeys, []); // id repeats, tag repeats
  assert.ok(r.scores.uniqueness < 100);
});

test('consistency: whitespace and case-variants flagged', () => {
  const r = assessQuality(mkDs(['c'], [
    { c: ' padded' }, { c: 'Yes' }, { c: 'yes' }, { c: 'no' }
  ]));
  const trim = r.issues.find((i) => /whitespace/.test(i.detail));
  const casing = r.issues.find((i) => /casings/.test(i.detail));
  assert.ok(trim);
  assert.ok(casing);
  assert.ok(r.scores.consistency < 100);
});

test('outliers: reported as WATCH but do not lower any score', () => {
  const rows = [10, 11, 12, 10, 11, 12, 10, 5000].map((n, i) => ({ id: String(i + 1), n: String(n) }));
  const r = assessQuality(mkDs(['id', 'n'], rows));
  const issue = r.issues.find((i) => i.dimension === 'outliers');
  assert.ok(issue);
  assert.equal(issue.count, 1);
  assert.equal(r.overall, 100); // informational only
});

test('issues sorted with validity before consistency', () => {
  const r = assessQuality(mkDs(['d', 'c'], [
    { d: '2026-01-01', c: ' x' },
    { d: 'oops', c: 'y' }
  ]));
  const dims = r.issues.map((i) => i.dimension);
  assert.ok(dims.indexOf('validity') < dims.indexOf('consistency'));
});
