import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseCsv, parseJson, parseJsonl, tokenizeCsv,
  detectFormat, detectDelimiter, loadDataset, cellString
} from '../src/lib/ingest.js';

function tmpFile(name, content) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'assay-'));
  const f = path.join(dir, name);
  writeFileSync(f, content);
  return { f, dir };
}

// --- CSV ----------------------------------------------------------------------

test('parseCsv reads a header and rows as strings', () => {
  const ds = parseCsv('name,age\nAda,36\nGrace,45\n');
  assert.deepEqual(ds.columns, ['name', 'age']);
  assert.equal(ds.rows.length, 2);
  assert.deepEqual(ds.rows[0], { name: 'Ada', age: '36' });
  assert.deepEqual(ds.rows[1], { name: 'Grace', age: '45' });
});

test('parseCsv handles quotes, embedded commas, newlines, and escaped quotes', () => {
  const csv = 'id,note\n1,"hello, world"\n2,"line1\nline2"\n3,"she said ""hi"""\n';
  const ds = parseCsv(csv);
  assert.equal(ds.rows.length, 3);
  assert.equal(ds.rows[0].note, 'hello, world');
  assert.equal(ds.rows[1].note, 'line1\nline2');
  assert.equal(ds.rows[2].note, 'she said "hi"');
});

test('unquoted empty field is null; quoted empty field is an empty string', () => {
  const ds = parseCsv('a,b,c\n1,,""\n');
  assert.equal(ds.rows[0].a, '1');
  assert.equal(ds.rows[0].b, null); // missing
  assert.equal(ds.rows[0].c, '');   // present but empty
});

test('detectDelimiter picks semicolon and tab', () => {
  assert.equal(detectDelimiter('a;b;c\n1;2;3'), ';');
  assert.equal(detectDelimiter('a\tb\tc\n1\t2\t3'), '\t');
  assert.equal(detectDelimiter('a,b,c\n1,2,3'), ',');
});

test('parseCsv sniffs a semicolon delimiter', () => {
  const ds = parseCsv('name;city\nAda;London\n');
  assert.equal(ds.delimiter, ';');
  assert.deepEqual(ds.columns, ['name', 'city']);
  assert.deepEqual(ds.rows[0], { name: 'Ada', city: 'London' });
});

test('ragged rows are flagged as a warning', () => {
  const ds = parseCsv('a,b\n1,2,3\n');
  assert.equal(ds.rows[0].a, '1');
  assert.equal(ds.rows[0].b, '2');
  assert.equal(ds.warnings.length, 1);
  assert.equal(ds.warnings[0].type, 'ragged-row');
});

test('blank lines are dropped', () => {
  const ds = parseCsv('a,b\n1,2\n\n3,4\n');
  assert.equal(ds.rows.length, 2);
});

test('a header-only CSV yields columns and zero rows', () => {
  const ds = parseCsv('a,b,c\n');
  assert.deepEqual(ds.columns, ['a', 'b', 'c']);
  assert.equal(ds.rows.length, 0);
});

test('tokenizeCsv keeps whether each field was quoted', () => {
  const rows = tokenizeCsv('x,"y"\n', ',');
  assert.equal(rows[0][0].quoted, false);
  assert.equal(rows[0][1].quoted, true);
});

// --- JSON / JSONL -------------------------------------------------------------

test('parseJson reads an array of objects and unions keys in first-seen order', () => {
  const ds = parseJson('[{"a":1,"b":2},{"a":3,"c":4}]');
  assert.deepEqual(ds.columns, ['a', 'b', 'c']);
  assert.equal(ds.rows.length, 2);
  assert.equal(ds.rows[0].a, 1);
  assert.equal(ds.rows[1].c, 4);
  assert.equal(ds.rows[1].b, undefined); // absent, not null (key simply missing)
});

test('parseJson wraps a single object as one row', () => {
  const ds = parseJson('{"a":1,"b":2}');
  assert.equal(ds.rows.length, 1);
  assert.deepEqual(ds.columns, ['a', 'b']);
});

test('parseJson maps an array of primitives to a value column', () => {
  const ds = parseJson('[1,2,3]');
  assert.deepEqual(ds.columns, ['value']);
  assert.equal(ds.rows.length, 3);
  assert.equal(ds.rows[2].value, 3);
});

test('nested objects are JSON-stringified for v1', () => {
  const ds = parseJson('[{"a":{"x":1}}]');
  assert.equal(ds.rows[0].a, '{"x":1}');
});

test('null values stay null', () => {
  const ds = parseJson('[{"a":null}]');
  assert.equal(ds.rows[0].a, null);
});

test('parseJsonl reads one object per line and reports the bad line', () => {
  const ds = parseJsonl('{"a":1}\n{"a":2}\n');
  assert.equal(ds.rows.length, 2);
  assert.equal(ds.rows[1].a, 2);
  assert.throws(() => parseJsonl('{"a":1}\nnot json\n'), /line 2/);
});

// --- format detection + loadDataset ------------------------------------------

test('detectFormat uses the extension, then sniffs', () => {
  assert.equal(detectFormat('x.csv', ''), 'csv');
  assert.equal(detectFormat('x.tsv', ''), 'csv');
  assert.equal(detectFormat('x.json', ''), 'json');
  assert.equal(detectFormat('x.jsonl', ''), 'jsonl');
  assert.equal(detectFormat('noext', '[{"a":1}]'), 'json');
  assert.equal(detectFormat('noext', '{"a":1}\n{"a":2}'), 'jsonl');
  assert.equal(detectFormat('noext', 'a,b\n1,2'), 'csv');
});

test('cellString stringifies primitives and passes null through', () => {
  assert.equal(cellString(3), '3');
  assert.equal(cellString(true), 'true');
  assert.equal(cellString('hi'), 'hi');
  assert.equal(cellString(null), null);
});

test('loadDataset reads a file end to end and sets counts + source', () => {
  const { f, dir } = tmpFile('people.csv', 'name,age\nAda,36\nGrace,45\n');
  try {
    const ds = loadDataset(f);
    assert.equal(ds.source.format, 'csv');
    assert.equal(ds.source.file, 'people.csv');
    assert.equal(ds.rowCount, 2);
    assert.equal(ds.columnCount, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loadDataset strips a UTF-8 BOM', () => {
  const BOM = String.fromCharCode(0xfeff);
  const { f, dir } = tmpFile('bom.csv', BOM + 'name,age\nAda,36\n');
  try {
    const ds = loadDataset(f);
    assert.deepEqual(ds.columns, ['name', 'age']); // not BOM-prefixed "name"
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
