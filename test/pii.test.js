import test from 'node:test';
import assert from 'node:assert/strict';
import { luhnValid, ssnValid, maskValue, scanColumn, scanPii, SECRET_DETECTORS } from '../src/lib/pii.js';

// --- validators -------------------------------------------------------------

test('luhnValid: real card shapes pass, random digits fail', () => {
  assert.equal(luhnValid('4111111111111111'), true); // classic Visa test number
  assert.equal(luhnValid('5500005555555559'), true);
  assert.equal(luhnValid('4111111111111112'), false); // bad checksum
  assert.equal(luhnValid('1234567812345678'), false);
  assert.equal(luhnValid('123'), false); // too short
});

test('ssnValid: SSA area/group/serial rules', () => {
  assert.equal(ssnValid('219-09-9999'), true);
  assert.equal(ssnValid('000-12-3456'), false); // area 000
  assert.equal(ssnValid('666-12-3456'), false); // area 666
  assert.equal(ssnValid('912-12-3456'), false); // area 9xx
  assert.equal(ssnValid('219-00-3456'), false); // group 00
  assert.equal(ssnValid('219-09-0000'), false); // serial 0000
  assert.equal(ssnValid('21-909-9999'), false); // wrong shape
});

test('maskValue never echoes the value', () => {
  assert.equal(maskValue('ada@example.com'), 'ad…(15)');
  assert.equal(maskValue('ab'), '…');
});

// --- secret detectors stay in sync with raphael scrub.js -----------------------

test('secret detectors match the canonical scrub.js examples', () => {
  const find = (type, s) => SECRET_DETECTORS.find((d) => d.type === type).find(s);
  assert.ok(find('secret:aws-key', 'key AKIAIOSFODNN7EXAMPLE here'));
  assert.ok(find('secret:github-token', 'ghp_abcdefghijklmnopqrstuv123456'));
  assert.ok(find('secret:stripe-key', 'sk_live_abcdefghijklmnop'));
  assert.ok(find('secret:slack-token', 'xoxb-1234567890-abc'));
  assert.ok(find('secret:jwt', 'eyJhbGciOiJI.eyJzdWIiOiIx.SflKxwRJSMeKKF2QT4'));
  assert.ok(find('secret:url-credentials', 'postgres://user:pass@db.example.com/x'));
  assert.ok(find('secret:private-key', '-----BEGIN RSA PRIVATE KEY-----'));
  assert.equal(find('secret:aws-key', 'AKIA-not-a-key'), null);
});

// --- scanColumn ------------------------------------------------------------------

const rows = (name, values) => values.map((v) => ({ [name]: v }));

test('scanColumn: email column detected with high confidence', () => {
  const f = scanColumn('contact', rows('contact', ['a@example.com', 'b@example.com', null]));
  assert.equal(f.length, 1);
  assert.equal(f[0].type, 'email');
  assert.equal(f[0].matchCount, 2);
  assert.equal(f[0].confidence, 'high'); // 2/2 present values
  assert.equal(f[0].sample, 'a@…(13)');
});

test('scanColumn: one SSN buried in free text is still critical', () => {
  const f = scanColumn('notes', rows('notes', ['all fine', 'ssn is 219-09-9999 do not share', 'ok']));
  const ssn = f.find((x) => x.type === 'ssn');
  assert.ok(ssn);
  assert.equal(ssn.severity, 'critical');
  assert.equal(ssn.confidence, 'high'); // criticals are always high-confidence findings
  assert.equal(ssn.matchCount, 1);
});

test('scanColumn: credit card requires Luhn; random 16 digits do not fire', () => {
  const hit = scanColumn('card', rows('card', ['4111 1111 1111 1111']));
  assert.ok(hit.find((x) => x.type === 'credit-card'));
  const miss = scanColumn('card', rows('card', ['1234 5678 1234 5678']));
  assert.equal(miss.find((x) => x.type === 'credit-card'), undefined);
});

test('scanColumn: phone needs separators or +; ids and dates do not fire', () => {
  const hit = scanColumn('c', rows('c', ['+1-202-555-0173', '202-555-0198']));
  assert.equal(hit.find((x) => x.type === 'phone').matchCount, 2);
  const ids = scanColumn('c', rows('c', ['1234567890', '42']));
  assert.equal(ids.find((x) => x.type === 'phone'), undefined);
  const dates = scanColumn('c', rows('c', ['2026-01-04']));
  assert.equal(dates.find((x) => x.type === 'phone'), undefined);
  // an SSN must report as ssn only, not double-fire as a phone
  const ssn = scanColumn('c', rows('c', ['219-09-9999']));
  assert.equal(ssn.find((x) => x.type === 'phone'), undefined);
  assert.ok(ssn.find((x) => x.type === 'ssn'));
});

test('scanColumn: ip-address validates octets', () => {
  const hit = scanColumn('c', rows('c', ['192.168.1.1']));
  assert.equal(hit.find((x) => x.type === 'ip-address').severity, 'low');
  const miss = scanColumn('c', rows('c', ['999.999.999.999']));
  assert.equal(miss.find((x) => x.type === 'ip-address'), undefined);
});

test('scanColumn: secrets in a column are critical and never sampled', () => {
  const f = scanColumn('cfg', rows('cfg', ['AKIAIOSFODNN7EXAMPLE']));
  const s = f.find((x) => x.type === 'secret:aws-key');
  assert.equal(s.severity, 'critical');
  assert.equal(s.sample, null);
});

test('scanColumn: column-name hints fire when content cannot match', () => {
  const dob = scanColumn('date_of_birth', rows('date_of_birth', ['2001-04-12']));
  const hint = dob.find((x) => x.type === 'date-of-birth');
  assert.equal(hint.source, 'column-name');
  assert.equal(hint.confidence, 'low');

  const pwd = scanColumn('password_hash', rows('password_hash', ['x']));
  assert.equal(pwd.find((x) => x.type === 'password').severity, 'critical');

  // no duplicate: content email finding suppresses the email name-hint
  const email = scanColumn('email', rows('email', ['a@example.com']));
  assert.equal(email.filter((x) => x.type === 'email').length, 1);
  assert.equal(email[0].source, 'content');
});

// --- scanPii (end to end) -----------------------------------------------------------

test('scanPii: summary counts and clean columns omitted', () => {
  const ds = {
    source: { file: 't.csv', format: 'csv' },
    rowCount: 2,
    columns: ['id', 'email', 'notes'],
    rows: [
      { id: '1', email: 'a@example.com', notes: 'card 4111 1111 1111 1111' },
      { id: '2', email: 'b@example.com', notes: 'fine' }
    ]
  };
  const r = scanPii(ds);
  assert.equal(r.columns.length, 2); // id is clean
  assert.equal(r.summary.critical, 1); // the card
  assert.ok(r.summary.medium >= 1); // the emails
});
