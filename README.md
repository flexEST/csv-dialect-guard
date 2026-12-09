# CSV Dialect Guard

Preflight an unfamiliar CSV export before importing it. Give the CLI the delimiters your importer supports and the exact fields your schema requires. It reports a delimiter only if exactly one candidate passes the whole file. It never rewrites or imports the CSV.

## Try it

Node.js 20+ is required. There are no dependencies.

```sh
node audit.mjs fixtures/demo.csv --dialects=comma,semicolon --header=ID --header=Location --strict
node audit.mjs fixtures/wrong-width.csv --dialects=comma,semicolon --header=ID --header=Location --strict
node --test
```

The first synthetic export uses semicolons and includes a comma and a multiline field inside quotes. The second intentionally exits 1: the semicolon candidate sees fewer fields than expected in a record spanning physical lines 2–3.

## Rules

- `--dialects=` accepts any ordered, distinct subset of `comma`, `semicolon`, `tab`, and `pipe`. The first match does not win. For example, a one-column export may be valid for all four delimiters and is reported as ambiguous.
- Pass `--header=NAME` once per required header. Names are exact and case-sensitive; no trimming, aliases or normalization. Extra columns and reordered headers are allowed; duplicate or empty header names are not.
- The first logical record is the header. Every data record must have the same number of fields as the header. A blank physical record outside quotes is a single empty field, not an ignored line; a final line terminator does not introduce a blank record.
- Double quotes may open only at the start of a field; a doubled quote represents one literal quote. Delimiter, record terminator or EOF must follow a closing quote. LF and CRLF are accepted and counted as one physical line break, including inside quotes. A bare CR is rejected. Strict UTF-8, optionally with a leading BOM, is required.
- The bounds are 4 MiB, 100,000 logical records including the header, and 1,024 fields per record. Quoting errors and exceeded record or field limits stop that candidate because later physical lines may not be reliable record boundaries. Width errors allow scanning to continue.

## Reading the JSON

`decision` is `matched`, `no_match`, or `ambiguous`; `dialect` is null unless one candidate uniquely passed. For each candidate the output includes the header width, scanned data-record count, issue count, whether structural scanning completed, and up to eight examples with 1-based logical record and inclusive physical line range. For a structural error, the range ends where parsing stopped, not at a guessed record boundary. No data-field values are emitted. Header-only input is allowed if the headers validate.

Exit 0: report generated (or help requested). Exit 1: with `--strict`, no unique dialect passed. Exit 2: invalid options, input encoding, size or read error; no report. A match confirms CSV structure against the supplied header and delimiters, not semantic types or suitability for spreadsheet formulas.

MIT licensed.
