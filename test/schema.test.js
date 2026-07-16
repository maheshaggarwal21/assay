import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyValue, resolveType, inferColumn, inferSchema } from '../src/lib/schema.js';

// --- classifyValue -------------------------------------------------------------

test('classifyValue: booleans (words, not 0/1)', () => {
  assert.equal(classifyValue('true'), 'boolean');
  assert.equal(classifyValue('FALSE'), 'boolean');
  assert.equal(classifyValue('Yes'), 'boolean');
  assert.equal(classifyValue('no'), 'boolean');
  assert.equal(classifyValue(true), 'boolean');
  assert.equal(classifyValue('1'), 'integer'); // 0/1 are NOT booleans
  assert.equal(classifyValue('0'), 'integer');
});

test('classifyValue: integers and numbers; leading zeros stay strings', () => {
  assert.equal(classifyValue('42'), 'integer');
  assert.equal(classifyValue('-7'), 'integer');
  assert.equal(classifyValue('+3'), 'integer');
  assert.equal(classifyValue('3.14'), 'number');
  assert.equal(classifyValue('-0.5'), 'number');
  assert.equal(classifyValue('.5'), 'number');
  assert.equal(classifyValue('1e6'), 'number');
  assert.equal(classifyValue(7), 'integer'); // native JSON number
  assert.equal(classifyValue(7.5), 'number');
  // codes, not numbers:
  assert.equal(classifyValue('007'), 'string');
  assert.equal(classifyValue('02115'), 'string');
  assert.equal(classifyValue('007.5'), 'string');
});

test('classifyValue: uuid / email / url', () => {
  assert.equal(classifyValue('123e4567-e89b-12d3-a456-426614174000'), 'uuid');
  assert.equal(classifyValue('ada@example.com'), 'email');
  assert.equal(classifyValue('https://example.com/x?y=1'), 'url');
  assert.equal(classifyValue('http://a.io'), 'url');
  assert.equal(classifyValue('ftp://example.com'), 'string'); // only http(s)
  assert.equal(classifyValue('not-an@email'), 'string'); // no TLD
});

test('classifyValue: date and datetime with real-date validation', () => {
  assert.equal(classifyValue('2026-01-04'), 'date');
  assert.equal(classifyValue('2026-13-01'), 'string'); // month 13
  assert.equal(classifyValue('2026-02-30'), 'string'); // Feb 30
  assert.equal(classifyValue('2026-01-04T10:30:00Z'), 'datetime');
  assert.equal(classifyValue('2026-01-04 10:30'), 'datetime');
  assert.equal(classifyValue('2026-01-04T10:30:00+05:30'), 'datetime');
  assert.equal(classifyValue('not-a-date'), 'string');
});

test('classifyValue: null and empty carry no type', () => {
  assert.equal(classifyValue(null), null);
  assert.equal(classifyValue(undefined), null);
  assert.equal(classifyValue(''), null);
  assert.equal(classifyValue('   '), null); // whitespace-only = empty
});

// --- resolveType ----------------------------------------------------------------

test('resolveType: single, int+number collapse, mixed', () => {
  assert.deepEqual(resolveType({ integer: 5 }), { type: 'integer', mixed: false });
  assert.deepEqual(resolveType({ integer: 3, number: 2 }), { type: 'number', mixed: false });
  assert.deepEqual(resolveType({ integer: 3, string: 1 }), { type: 'string', mixed: true });
  assert.deepEqual(resolveType({}), { type: 'unknown', mixed: false });
});

// --- inferColumn ------------------------------------------------------------------

const rows = (name, values) => values.map((v) => ({ [name]: v }));

test('inferColumn: integer column with range, nulls, uniqueness', () => {
  const col = inferColumn('n', rows('n', ['3', '1', '2', null]));
  assert.equal(col.type, 'integer');
  assert.equal(col.nullable, true);
  assert.equal(col.nullCount, 1);
  assert.deepEqual(col.range, { min: 1, max: 3 });
  assert.equal(col.unique, true);
  assert.equal(col.distinctCount, 3);
});

test('inferColumn: mixed column flags drift; empty strings tracked not typed', () => {
  const col = inferColumn('d', rows('d', ['2026-01-04', 'not-a-date', '', null]));
  assert.equal(col.type, 'string');
  assert.equal(col.mixed, true);
  assert.equal(col.emptyCount, 1);
  assert.equal(col.nullCount, 1);
  assert.equal(col.presentCount, 2);
  assert.deepEqual(col.typeCounts, { date: 1, string: 1 });
});

test('inferColumn: date column ranges lexicographically; constant detected', () => {
  const dates = inferColumn('d', rows('d', ['2026-02-01', '2026-01-04', '2026-03-15']));
  assert.equal(dates.type, 'date');
  assert.deepEqual(dates.range, { min: '2026-01-04', max: '2026-03-15' });

  const konst = inferColumn('k', rows('k', ['a', 'a', 'a']));
  assert.equal(konst.constant, true);
  assert.equal(konst.unique, false);
});

test('inferColumn: string length range; all-null column is unknown', () => {
  const s = inferColumn('s', rows('s', ['ab', 'abcd', 'a']));
  assert.deepEqual(s.length, { min: 1, max: 4 });

  const empty = inferColumn('x', rows('x', [null, null]));
  assert.equal(empty.type, 'unknown');
  assert.equal(empty.presentCount, 0);
  assert.equal(empty.unique, false);
});

// --- inferSchema (end to end over ingest shapes) ------------------------------------

test('inferSchema: full dataset', () => {
  const ds = {
    source: { file: 't.csv', format: 'csv' },
    rowCount: 3,
    columns: ['id', 'email', 'score'],
    rows: [
      { id: '1', email: 'a@example.com', score: '1.5' },
      { id: '2', email: 'b@example.com', score: '2' },
      { id: '3', email: null, score: '0.5' }
    ]
  };
  const s = inferSchema(ds);
  assert.equal(s.columns.length, 3);
  const [id, email, score] = s.columns;
  assert.equal(id.type, 'integer');
  assert.equal(id.unique, true);
  assert.equal(email.type, 'email');
  assert.equal(email.nullable, true);
  assert.equal(score.type, 'number'); // ints + floats collapse
  assert.deepEqual(score.range, { min: 0.5, max: 2 });
});
