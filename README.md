# Assay

**Vet a dataset before you trust it.** Point `assay` at a CSV, JSON, or JSONL file and it tells
you what's inside — the schema, any personal/sensitive data, the quality problems, and an
enforceable data contract — so you never load, ship, or share a file blind.

**Status: early development (v0.1).** Built as a fully offline, dependency-free CLI.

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

Supported inputs: `.csv` / `.tsv`, `.json` (an array of objects, or a single object),
`.jsonl` / `.ndjson`. The format is taken from the extension, or sniffed from the content.
The CSV reader handles quoted fields, embedded commas and newlines, escaped quotes, `;`/tab/`|`
delimiters, and a UTF-8 BOM; an unquoted empty field reads as missing (`null`), a quoted `""`
as a present-but-empty string.

## Roadmap (v1 milestones)

- [x] **M1 — ingest core** + `assay profile`
- [x] **M2 — schema inference**: per-column type (integer/number/bool/date/email/uuid/url/…),
      nullability, cardinality, ranges → `assay schema`
- [ ] **M3 — PII / sensitive-data report**: column-level detection (email, phone, SSN, card
      w/ Luhn, IP, secrets, name/address) with confidence + severity → `assay pii`
- [ ] **M4 — data-quality report**: completeness, uniqueness (+ candidate keys), validity,
      consistency, numeric outliers → `assay quality`
- [ ] **M5 — data contract**: emit an enforceable contract + redaction plan; validate a file
      against one (`assay check --contract`); `assay report` = everything

## Development

```
npm test        # node:test, no framework
```

## License

MIT © 2026 Mahesh Aggarwal
