import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const root = new URL('..', import.meta.url);
const command = (file, flags) => spawnSync(process.execPath, ['audit.mjs', file, ...flags], { cwd: root, encoding: 'utf8' });
const defaults = ['--dialects=comma,semicolon', '--header=ID', '--header=Location', '--strict'];
function input(t, data, flags = defaults) {
  const dir = mkdtempSync(join(tmpdir(), 'csv-guard-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const file = join(dir, 'input.csv');
  writeFileSync(file, data);
  return command(file, flags);
}
function success(run, status) {
  assert.equal(run.status, status, run.stderr);
  assert.equal(run.stderr, '');
  return JSON.parse(run.stdout);
}

test('demo uniquely identifies semicolon with embedded comma and newline', () => {
  const r = success(command('fixtures/demo.csv', defaults), 0);
  assert.equal(r.decision, 'matched');
  assert.equal(r.dialect, 'semicolon');
  assert.equal(r.candidates[1].dataRecordsScanned, 2);
  assert.equal(r.candidates[0].valid, false);
});
test('wrong-width record reports full physical range including multiline field', () => {
  const r = success(command('fixtures/wrong-width.csv', defaults), 1);
  assert.equal(r.decision, 'no_match');
  assert.deepEqual(r.candidates[1].examples, [
    { code: 'wrong_width', record: 2, startLine: 2, endLine: 3, expected: 3, actual: 2 },
  ]);
});
test('BOM, CRLF, escaped double quotes, empty final field, and no terminal newline', t => {
  const r = success(input(t, '\uFEFF"ID","Location","Label ""quoted"""\r\n01,"start\r\nend",'), 0);
  assert.equal(r.dialect, 'comma');
  assert.equal(r.candidates[0].headerWidth, 3);
  assert.equal(r.candidates[0].dataRecordsScanned, 1);
});
test('equally valid dialects do not produce a recommendation', t => {
  const r = success(input(t, 'ID\nA\nB\n', ['--dialects=comma,tab,pipe', '--header=ID', '--strict']), 1);
  assert.equal(r.decision, 'ambiguous');
  assert.equal(r.dialect, null);
  assert.deepEqual(r.matchingDialects, ['comma', 'tab', 'pipe']);
});
test('rejects structural quote problems without guessing resynchronization', t => {
  for (const [record, code] of [['"ok" space,x', 'text_after_quote'], ['a"b,c', 'unexpected_quote'], ['"a\nb\n', 'unclosed_quote']]) {
    const r = success(input(t, 'ID,Location\n' + record), 1);
    assert.equal(r.candidates[0].scanComplete, false);
    assert.equal(r.candidates[0].examples[0].code, code);
    assert.equal(r.candidates[0].examples[0].endLine, code === 'unclosed_quote' ? 3 : 2);
  }
});
test('headers are exact, may be reordered, and cannot be duplicate or empty', t => {
  let r = success(input(t, 'Location,ID\nHQ,42\n'), 0);
  assert.equal(r.dialect, 'comma');
  r = success(input(t, 'id,Location,Location,\n42,HQ,HQ,\n'), 1);
  assert.deepEqual(r.candidates[0].examples.map(x => x.code), ['empty_header', 'duplicate_header', 'missing_headers']);
  assert.deepEqual(r.candidates[0].examples[2].required, ['ID']);
});
test('only candidate names configured are evaluated; tab success and pipe failure', t => {
  const r = success(input(t, 'ID\tLocation\n42\tHQ', ['--dialects=pipe,tab', '--header=ID', '--header=Location']), 0);
  assert.equal(r.dialect, 'tab');
  assert.deepEqual(r.candidates.map(x => x.dialect), ['pipe', 'tab']);
});
test('bare CR is rejected even in quoted text', t => {
  const r = success(input(t, 'ID,Location\n42,"A\rB"\n'), 1);
  assert.equal(r.candidates[0].examples[0].code, 'bare_carriage_return');
});
test('continues on bad widths but bounds retained examples', t => {
  const r = success(input(t, 'ID,Location\n' + 'one\n'.repeat(12), ['--dialects=comma','--header=ID']), 0);
  assert.equal(r.candidates[0].issueCount, 12);
  assert.equal(r.candidates[0].examples.length, 8);
  assert.equal(r.candidates[0].dataRecordsScanned, 12);
});
test('rejects invalid UTF-8, NUL, byte-limit breach and invalid options', t => {
  for (const [data, flags, marker] of [
    [Buffer.from([0xff]), defaults, /UTF-8|utf-8/i],
    ['\x00', defaults, /NUL/],
    [Buffer.alloc(4 * 1024 * 1024 + 1), defaults, /4 MiB/],
    ['ID,Location\n', ['--dialects=comma,comma', '--header=ID'], /distinct --dialects/],
  ]) {
    const r = input(t, data, flags);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, marker);
  }
});
