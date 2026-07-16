// PII / sensitive-data detection: find personal and secret data in a dataset
// BEFORE it gets loaded, shipped, or shared.
//
// Three detector kinds, all deterministic:
//   1. Content patterns  — the value itself looks like PII (email, phone, SSN,
//      credit card w/ Luhn, IP). Patterns search WITHIN values too, so an SSN
//      buried in a free-text "notes" field is still found.
//   2. Secret patterns   — ported shape-for-shape from raphael's scrub.js
//      SECRET_RULES (AWS/GitHub/Stripe/Slack keys, private keys, JWTs,
//      url-credentials, bearer tokens), so both tools agree on what a secret is.
//   3. Column-name hints — names like `ssn`, `dob`, `last_name` flag columns
//      whose content can't be pattern-matched (names, addresses, birthdays).
//
// Findings carry severity (critical/medium/low) + confidence (match rate).
// The report never prints matched values — samples are masked.

import { cellString } from './ingest.js';

export const SEVERITIES = ['critical', 'medium', 'low'];

// --- validators -----------------------------------------------------------------

// Luhn checksum — the reason "4111111111111111" is a card and "1234567812345678" is not.
export function luhnValid(digits) {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

// SSA rules: area not 000/666/9xx, group not 00, serial not 0000.
export function ssnValid(s) {
  const m = s.match(/^(\d{3})-(\d{2})-(\d{4})$/);
  if (!m) return false;
  const [, area, group, serial] = m;
  if (area === '000' || area === '666' || area[0] === '9') return false;
  if (group === '00' || serial === '0000') return false;
  return true;
}

function ipv4Valid(s) {
  const parts = s.split('.');
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && +p <= 255);
}

// --- content detectors ------------------------------------------------------------

// Each: { type, severity, find(s) -> matched-string | null }. Patterns are built
// fresh per call (no shared /g lastIndex).
function reFind(pattern, flags) {
  return (s) => {
    const m = s.match(new RegExp(pattern, flags));
    return m ? m[0] : null;
  };
}

const findCardCandidate = reFind('\\b(?:\\d[ -]?){13,19}\\b');

export const CONTENT_DETECTORS = [
  { type: 'email', severity: 'medium', find: reFind('[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}') },
  {
    type: 'ssn', severity: 'critical',
    find: (s) => {
      const m = s.match(/\b\d{3}-\d{2}-\d{4}\b/);
      return m && ssnValid(m[0]) ? m[0] : null;
    }
  },
  {
    type: 'credit-card', severity: 'critical',
    find: (s) => {
      const m = findCardCandidate(s);
      if (!m) return null;
      const digits = m.replace(/[ -]/g, '');
      return luhnValid(digits) ? m : null;
    }
  },
  {
    // needs a + prefix or separators so plain integer/id columns never trip it;
    // bare 10-digit numbers are only flagged via a column-name hint
    type: 'phone', severity: 'medium',
    find: (s) => {
      const m = s.match(/(?:\+\d{1,3}[ .-]?)?(?:\(\d{1,4}\)[ .-]?)?\d{2,4}(?:[ .-]\d{2,4}){1,4}/);
      if (!m) return null;
      const digits = m[0].replace(/\D/g, '');
      if (digits.length < 7 || digits.length > 15) return null;
      if (!/[+() .-]/.test(m[0])) return null; // must not be a bare number
      const t = m[0].trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return null; // a date is not a phone
      if (/^\d{3}-\d{2}-\d{4}$/.test(t)) return null; // an SSN shape is not a phone
      return m[0];
    }
  },
  {
    type: 'ip-address', severity: 'low',
    find: (s) => {
      const m = s.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
      return m && ipv4Valid(m[0]) ? m[0] : null;
    }
  }
];

// Secret shapes ported from raphael scrub.js SECRET_RULES — kept in sync by hand,
// verified by tests using the same canonical examples. All severity critical.
export const SECRET_DETECTORS = [
  ['secret:private-key', '-----BEGIN [A-Z ]*PRIVATE KEY-----'],
  ['secret:aws-key', '\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b'],
  ['secret:github-token', '\\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\\b'],
  ['secret:github-pat', '\\bgithub_pat_[A-Za-z0-9_]{20,}\\b'],
  ['secret:stripe-key', '\\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}\\b'],
  ['secret:slack-token', '\\bxox[baprs]-[A-Za-z0-9-]{10,}\\b'],
  ['secret:jwt', '\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\b'],
  ['secret:url-credentials', '\\b[a-z][a-z0-9+.-]*:\\/\\/[^\\s:@/]+:[^\\s:@/]+@', 'i'],
  ['secret:bearer', '\\bBearer\\s+[A-Za-z0-9._~+/-]{16,}=*']
].map(([type, pattern, flags]) => ({ type, severity: 'critical', find: reFind(pattern, flags) }));

const DETECTORS = [...SECRET_DETECTORS, ...CONTENT_DETECTORS];

// --- column-name hints -------------------------------------------------------------

// For PII whose content can't be pattern-matched. A hint alone = a finding with
// source 'column-name' — worth a look, not proof.
export const NAME_HINTS = [
  { type: 'ssn', severity: 'critical', re: /\bssn\b|social.?security/i },
  { type: 'person-name', severity: 'medium', re: /^(full.?name|first.?name|last.?name|surname|name)$/i },
  { type: 'address', severity: 'medium', re: /address|street|city|zip.?code|postal/i },
  { type: 'date-of-birth', severity: 'medium', re: /\bdob\b|birth.?date|date.?of.?birth|\bborn\b/i },
  { type: 'phone', severity: 'medium', re: /phone|mobile|\btel\b|telephone/i },
  { type: 'email', severity: 'medium', re: /e.?mail/i },
  { type: 'password', severity: 'critical', re: /password|passwd|\bpwd\b/i },
  { type: 'api-key', severity: 'critical', re: /api.?key|secret|token/i }
];

// --- report ---------------------------------------------------------------------

// Never echo PII back: first 2 chars + length. "ada@example.com" -> "ad…(15)"
export function maskValue(s) {
  if (s.length <= 2) return '…';
  return `${s.slice(0, 2)}…(${s.length})`;
}

function confidence(rate) {
  if (rate >= 0.8) return 'high';
  if (rate >= 0.3) return 'medium';
  return 'low';
}

// Scan one column. Returns findings: [{ type, severity, source, matchCount,
// matchRate, confidence, sample }]. Secrets are never sampled, even masked.
export function scanColumn(name, rows) {
  const hits = new Map(); // type -> { detector, count, sample }
  let presentCount = 0;

  for (const row of rows) {
    const s = cellString(row[name]);
    if (s === null || s.trim() === '') continue;
    presentCount++;
    for (const det of DETECTORS) {
      const m = det.find(s);
      if (m === null) continue;
      const h = hits.get(det.type) || { detector: det, count: 0, sample: null };
      h.count++;
      if (h.sample === null && !det.type.startsWith('secret:')) h.sample = maskValue(m);
      hits.set(det.type, h);
    }
  }

  const findings = [];
  for (const [type, h] of hits) {
    const rate = presentCount ? h.count / presentCount : 0;
    findings.push({
      type,
      severity: h.detector.severity,
      source: 'content',
      matchCount: h.count,
      matchRate: Math.round(rate * 100) / 100,
      confidence: h.detector.severity === 'critical' ? 'high' : confidence(rate),
      sample: h.sample
    });
  }

  for (const hint of NAME_HINTS) {
    if (!hint.re.test(name)) continue;
    if (findings.some((f) => f.type === hint.type || f.type === `secret:${hint.type}`)) continue;
    findings.push({
      type: hint.type, severity: hint.severity, source: 'column-name',
      matchCount: 0, matchRate: 0, confidence: 'low', sample: null
    });
    break; // one name hint per column is enough
  }

  const rank = (f) => SEVERITIES.indexOf(f.severity) * 10 + (f.source === 'column-name' ? 1 : 0);
  findings.sort((a, b) => rank(a) - rank(b) || b.matchCount - a.matchCount);
  return findings;
}

// The full PII report for a dataset (as returned by loadDataset).
export function scanPii(ds) {
  const columns = [];
  for (const name of ds.columns) {
    const findings = scanColumn(name, ds.rows);
    if (findings.length) columns.push({ name, findings });
  }
  const all = columns.flatMap((c) => c.findings);
  return {
    source: ds.source,
    rowCount: ds.rowCount,
    columns,
    summary: {
      columnsFlagged: columns.length,
      critical: all.filter((f) => f.severity === 'critical').length,
      medium: all.filter((f) => f.severity === 'medium').length,
      low: all.filter((f) => f.severity === 'low').length
    }
  };
}
