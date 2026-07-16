# Assay

**Vet a dataset before you trust it.** Point `assay` at a CSV, JSON, or JSONL file and it tells
you what's inside — the schema, any personal/sensitive data, the quality problems, and an
enforceable data contract — so you never load, ship, or share a file blind.

**Status: v1 feature-complete.** Fully offline, dependency-free CLI — all five milestones shipped.

## Why

Every data handoff skips the same step: *actually looking at the file first.* A CSV from a
client, an export headed for a spreadsheet, a JSON dump about to be loaded into a model — you
find out what's wrong (a whole column of nulls, emails where you expected ids, a real SSN in a
"notes" field) only after it breaks something. Assay is that first look, made deterministic and
repeatable.

## Install

No dependencies. Node 18+.

```
git clone https://github.com/maheshaggarwal21/assay
cd assay
npm link          # puts `assay` on your PATH (or just run: node bin/assay.js ...)
```

## Usage

```
assay profile examples/people.csv
```

```
assay profile — people.csv  [csv ","]
  rows    : 5
  columns : 6
    - id  (100% filled)
    - name  (80% filled)
    - email  (80% filled)
    - phone  (60% filled)
    - signup_date  (100% filled)
    - notes  (60% filled)
```

```
assay schema examples/people.csv
```

```
assay schema — people.csv  [csv]  5 rows
  id : integer  [1 .. 5]
      distinct=5  unique
  email : email  [len 15-21]
      distinct=4  nullable (1 null), unique
  signup_date : string
      distinct=5  unique, MIXED date:4 string:1
  ...
```

`assay schema` infers each column's type (boolean, integer, number, uuid, email, url,
datetime, date, string), nullability, cardinality (distinct/unique/constant), and range
(numeric min–max, date span, or string lengths). `--json` emits the full machine-readable
schema. Deliberate calls: `0`/`1` are integers, not booleans; leading-zero numerics
(`007`, zip codes) stay strings — they're codes, and parsing them loses data; a column
mixing types is reported as `string` with a `MIXED` drift flag rather than silently
coerced. Empty strings carry no type signal but are counted separately from nulls.

```
assay pii examples/people.csv
```

```
assay pii — people.csv  [csv]  5 rows
  email:
    [MEDIUM] email  4 matches (100%)  confidence=high  e.g. ad…(15)
  phone:
    [MEDIUM] phone  3 matches (100%)  confidence=high  e.g. +1…(15)
  ...
  summary: 3 column(s) flagged — 0 critical, 3 medium, 0 low
```

`assay pii` finds personal and secret data before a file gets loaded, shipped, or shared:
emails, phones, SSNs (SSA-validated), credit cards (Luhn-checked), IPs, and API keys /
tokens / private keys (the same secret shapes as [raphael](https://github.com/maheshaggarwal21/raphael)'s
scrubber). Patterns search *inside* free-text fields too, so one SSN buried in a notes
column is still found. Column names like `dob` or `last_name` flag what content can't.
Matched values are never echoed — samples are masked, secrets not shown at all. Exits 1
on any critical finding (SSN, card, secret), so it can gate a pipeline.

```
assay quality examples/people.csv
```

```
assay quality — people.csv  [csv]  5 rows
  overall : 94/100
    completeness 80   validity 95.8   uniqueness 100   consistency 100
  keys    : id (unique + fully filled)
  issues:
    [VALIDITY] signup_date: 1 value(s) not date (types: date:4 string:1)
    [COMPLETENESS] phone: 2 missing (2 null, 0 empty)
    ...
```

`assay quality` scores four dimensions — completeness (fill rates), validity (values that
disagree with the column's inferred type), uniqueness (duplicate rows; also names candidate
keys), consistency (stray whitespace, `Yes`/`yes` case-variants) — plus numeric outliers
(IQR fences) as WATCH items that inform but don't count against the score. Every point lost
maps to a concrete, itemized issue. `--min <score>` turns it into a pipeline gate (exit 1
below the threshold).

```
assay contract examples/people.csv --out people.contract.json
assay check new-export.csv --contract people.contract.json
```

```
assay check — new-export.csv vs people.contract.json
  [VIOLATION] id: duplicate values in a unique column
  [VIOLATION] email: expected email, got string (mixed)
  [VIOLATION] notes: undeclared critical PII: ssn
  RESULT: FAIL — 3 violation(s), 0 warning(s)
```

`assay contract` turns what assay learned from a known-good file into an enforceable JSON
contract: each column's type, whether it's required and unique, every PII finding *declared*
(with a redaction action — drop critical, mask medium, review low), and a quality floor.
`assay check` validates any future file against it and exits 1 on violations — a broken key,
type drift, quality regression, or (the heart of it) **sensitive data the contract never
declared**, even in a brand-new column. Integer data still satisfies a `number` contract;
ranges are recorded but not enforced (new data legitimately extends them).

`assay report <file>` runs everything — profile, schema, pii, quality — with one verdict.

Supported inputs: `.csv` / `.tsv`, `.json` (an array of objects, or a single object),
`.jsonl` / `.ndjson`. The format is taken from the extension, or sniffed from the content.
The CSV reader handles quoted fields, embedded commas and newlines, escaped quotes, `;`/tab/`|`
delimiters, and a UTF-8 BOM; an unquoted empty field reads as missing (`null`), a quoted `""`
as a present-but-empty string.

## Roadmap (v1 milestones)

- [x] **M1 — ingest core** + `assay profile`
- [x] **M2 — schema inference**: per-column type (integer/number/bool/date/email/uuid/url/…),
      nullability, cardinality, ranges → `assay schema`
- [x] **M3 — PII / sensitive-data report**: column-level detection (email, phone, SSN, card
      w/ Luhn, IP, secrets, name/address) with confidence + severity → `assay pii`
- [x] **M4 — data-quality report**: completeness, uniqueness (+ candidate keys), validity,
      consistency, numeric outliers → `assay quality`
- [x] **M5 — data contract**: emit an enforceable contract + redaction plan; validate a file
      against one (`assay check --contract`); `assay report` = everything

## Development

```
npm test        # node:test, no framework
```

## License

MIT © 2026 Mahesh Aggarwal
