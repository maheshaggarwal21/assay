import test from 'node:test';
import assert from 'node:assert/strict';
import { emitContract, checkContract } from '../src/lib/contract.js';

const mkDs = (columns, rows, file = 't.csv') => ({
  source: { file, format: 'csv' },
  rowCount: rows.length,
  columns,
  rows
});

const GOOD = mkDs(['id', 'email', 'score'], [
  { id: '1', email: 'a@example.com', score: '10' },
  { id: '2', email: 'b@example.com', score: '20' },
  { id: '3', email: 'c@example.com', score: '15' }
]);

// --- emitContract ---------------------------------------------------------------

test('emitContract: locks types, required, unique, PII declarations, quality floor', () => {
  const c = emitContract(GOOD);
  assert.equal(c.contractVersion, 1);
  assert.deepEqual(c.columns.map((x) => x.name), ['id', 'email', 'score']);

  const id = c.columns[0];
  assert.equal(id.type, 'integer');
  assert.equal(id.required, true);
  assert.equal(id.unique, true);

  const email = c.pii.find((p) => p.column === 'email');
  assert.ok(email);
  assert.equal(email.findings[0].type, 'email');
  assert.equal(email.action, 'mask'); // medium PII -> mask before sharing

  assert.equal(c.quality.minOverall, 100);
});

test('emitContract: nullable columns are not required; ranges recorded', () => {
  const c = emitContract(mkDs(['a'], [{ a: '5' }, { a: null }]));
  assert.equal(c.columns[0].required, false);
  assert.deepEqual(c.columns[0].range, { min: 5, max: 5 });
});

// --- checkContract ----------------------------------------------------------------

test('checkContract: the emitting file passes its own contract', () => {
  const c = emitContract(GOOD);
  const r = checkContract(GOOD, c);
  assert.equal(r.pass, true);
  assert.deepEqual(r.violations, []);
});

test('checkContract: missing column, type drift, broken required + unique', () => {
  const c = emitContract(GOOD);
  const bad = mkDs(['id', 'score'], [
    { id: '1', score: 'high' },
    { id: '1', score: null }
  ]);
  const r = checkContract(bad, c);
  assert.equal(r.pass, false);
  const rules = r.violations.map((v) => v.rule).sort();
  assert.deepEqual(rules, ['column-missing', 'quality-floor', 'required', 'type', 'unique']);
});

test('checkContract: integer still satisfies a number contract', () => {
  const floats = mkDs(['n'], [{ n: '1.5' }, { n: '2.5' }]);
  const ints = mkDs(['n'], [{ n: '1' }, { n: '2' }]);
  const c = emitContract(floats);
  c.quality.minOverall = 0; // isolate the type rule
  const r = checkContract(ints, c);
  assert.ok(!r.violations.some((v) => v.rule === 'type'));
});

test('checkContract: undeclared critical PII fails, even in an extra column', () => {
  const c = emitContract(mkDs(['id'], [{ id: '1' }, { id: '2' }]));
  const leaky = mkDs(['id', 'notes'], [
    { id: '1', notes: 'ssn 219-09-9999' },
    { id: '2', notes: 'fine' }
  ]);
  const r = checkContract(leaky, c);
  assert.equal(r.pass, false);
  const v = r.violations.find((x) => x.rule === 'undeclared-pii');
  assert.equal(v.column, 'notes');
  assert.match(v.detail, /critical PII: ssn/);
  assert.ok(r.warnings.some((w) => w.rule === 'column-extra'));
});

test('checkContract: undeclared medium PII warns; declared PII stays quiet', () => {
  const c = emitContract(GOOD); // declares email as medium PII
  const withPhone = mkDs(['id', 'email', 'score', 'phone'], [
    { id: '1', email: 'a@example.com', score: '10', phone: '+1-202-555-0173' },
    { id: '2', email: 'b@example.com', score: '20', phone: '+1-202-555-0174' },
    { id: '3', email: 'c@example.com', score: '15', phone: '+1-202-555-0175' }
  ]);
  const r = checkContract(withPhone, c);
  assert.ok(!r.violations.some((v) => v.rule === 'undeclared-pii')); // email declared, phone is medium
  assert.ok(r.warnings.some((w) => w.rule === 'undeclared-pii' && w.column === 'phone'));
});

test('checkContract: quality floor enforced', () => {
  const c = emitContract(GOOD); // floor 100
  const holey = mkDs(['id', 'email', 'score'], [
    { id: '1', email: 'a@example.com', score: null },
    { id: '2', email: null, score: null },
    { id: '3', email: 'c@example.com', score: '15' }
  ]);
  const r = checkContract(holey, c);
  assert.ok(r.violations.some((v) => v.rule === 'quality-floor'));
});
