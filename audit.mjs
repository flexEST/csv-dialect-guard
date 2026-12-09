import { openSync, readSync, closeSync } from 'node:fs';
import { TextDecoder } from 'node:util';

const delimiters = new Map([['comma', ','], ['semicolon', ';'], ['tab', '\t'], ['pipe', '|']]);
const LIMIT = 4 * 1024 * 1024;
const MAX_RECORDS = 100_000;
const MAX_FIELDS = 1024;
const MAX_ISSUE_EXAMPLES = 8;
const usage = 'Usage: node audit.mjs FILE --dialects=comma,semicolon --header=ID --header=Name [--strict]';

function options(args) {
  if (!args.length || args[0].startsWith('--')) throw Error(usage);
  const [file, ...flags] = args;
  const required = [];
  let candidates, strict = false;
  for (const flag of flags) {
    if (flag === '--strict' && !strict) strict = true;
    else if (flag.startsWith('--header=') && flag.length > 9) required.push(flag.slice(9));
    else if (flag.startsWith('--dialects=') && !candidates) candidates = flag.slice(11).split(',');
    else throw Error('Unknown, repeated, or empty option: ' + flag);
  }
  if (!required.length || required.length > MAX_FIELDS || new Set(required).size !== required.length) {
    throw Error('Supply one or more distinct nonempty --header values');
  }
  if (!candidates?.length || new Set(candidates).size !== candidates.length || candidates.some(d => !delimiters.has(d))) {
    throw Error('Supply distinct --dialects names: comma, semicolon, tab, pipe');
  }
  return { file, candidates, required, strict };
}

function load(file) {
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(LIMIT + 1);
    let n = 0;
    while (n < buffer.length) {
      const read = readSync(fd, buffer, n, buffer.length - n, null);
      if (!read) break;
      n += read;
    }
    if (n > LIMIT) throw Error('Input exceeds 4 MiB');
    const result = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, n));
    if (result.includes('\0')) throw Error('NUL bytes are not allowed');
    return result;
  } finally {
    closeSync(fd);
  }
}

function audit(text, name, required) {
  const sep = delimiters.get(name);
  const examples = [];
  let issueCount = 0, headerWidth = null, records = 0;
  let line = 1, start = 1, width = 1, header = [], field = '';
  let state = 'start', touched = false;
  const issue = (code, detail = {}) => {
    issueCount++;
    if (examples.length < MAX_ISSUE_EXAMPLES) examples.push({ code, record: records + 1, startLine: start, endLine: line, ...detail });
  };
  const append = c => { if (records === 0) field += c; };
  function saveHeaderField() {
    if (records === 0) header.push(field);
    field = '';
  }
  function finish() {
    saveHeaderField();
    if (records === 0) {
      headerWidth = width;
      const names = new Set(header);
      if (names.has('')) issue('empty_header');
      if (names.size !== header.length) issue('duplicate_header');
      const missing = required.filter(h => !names.has(h));
      if (missing.length) issue('missing_headers', { required: missing });
      header = [];
    } else if (width !== headerWidth) {
      issue('wrong_width', { expected: headerWidth, actual: width });
    }
    records++;
    start = line + 1;
    width = 1;
    state = 'start';
    touched = false;
  }
  let fatal = false;
  for (let i = 0; i < text.length; i++) {
    let c = text[i];
    if (records >= MAX_RECORDS) { issue('record_limit'); fatal = true; break; }
    if (c === '\r') {
      if (text[i+1] !== '\n') { issue('bare_carriage_return'); fatal = true; break; }
      i++;
      c = '\n';
    }
    touched = true;
    if (state === 'quoted') {
      if (c === '"') state = 'after_quote';
      else {
        append(c);
        if (c === '\n') line++;
      }
    } else if (c === '\n') {
      finish();
      line++;
    } else if (c === sep) {
      saveHeaderField();
      width++;
      if (width > MAX_FIELDS) { issue('field_limit'); fatal = true; break; }
      state = 'start';
    } else if (c === '"') {
      if (state === 'start') state = 'quoted';
      else if (state === 'after_quote') { append('"'); state = 'quoted'; }
      else { issue('unexpected_quote'); fatal = true; break; }
    } else if (state === 'after_quote') {
      issue('text_after_quote'); fatal = true; break;
    } else {
      append(c);
      state = 'plain';
    }
  }
  if (!fatal) {
    if (state === 'quoted') {
      // At EOF directly after a newline, there is no additional physical line.
      if (text.endsWith('\n')) line--;
      issue('unclosed_quote');
      fatal = true;
    } else if (touched) finish();
    else if (!records) issue('empty_input');
  }
  return { dialect: name, valid: issueCount === 0, scanComplete: !fatal, headerWidth,
    dataRecordsScanned: Math.max(0, records - 1), issueCount, examples };
}

try {
  if (process.argv.length === 3 && process.argv[2] === '--help') console.log(usage);
  else {
    const { file, candidates, required, strict } = options(process.argv.slice(2));
    const data = load(file);
    const results = candidates.map(d => audit(data, d, required));
    const matchingDialects = results.filter(r => r.valid).map(r => r.dialect);
    const decision = matchingDialects.length > 1 ? 'ambiguous' : matchingDialects.length ? 'matched' : 'no_match';
    console.log(JSON.stringify({ decision, dialect: decision === 'matched' ? matchingDialects[0] : null, matchingDialects, candidates: results }, null, 2));
    if (strict && decision !== 'matched') process.exitCode = 1;
  }
} catch (error) {
  console.error('csv-dialect-guard: ' + error.message);
  process.exitCode = 2;
}
