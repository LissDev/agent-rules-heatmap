import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rules heatmap '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function invoke(...args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

function assertSuccess(run) {
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
}

test('demo exports evidence and gives a replayed case one vote', (t) => {
  const out = scratch(t);
  const report = join(out, 'report.html');
  const db = join(out, 'events.sqlite');

  const run = invoke('demo', '--out', out);
  assert.ifError(run.error);
  assert.ok(existsSync(report), 'demo must create a browsable report.html');
  assertSuccess(run);
  assert.equal(readFileSync(db).subarray(0, 16).toString(), 'SQLite format 3\0');
  const html = readFileSync(report, 'utf8');
  assert.match(html, /AGENTS\.md/);
  assert.match(html, /SKILL\.md/);

  function summarize() {
    const summary = invoke('summary', '--db', db, '--variant', 'A');
    assertSuccess(summary);
    return JSON.parse(summary.stdout);
  }

  const first = summarize();
  const before = first.sections.find(({ id }) => id === 'tdd-before');
  assert.ok(before?.text.trim(), 'the section must retain its source text');
  assert.deepEqual(before.counts, { met: 1, missed: 1, unknown: 1, notApplicable: 1 });
  assert.equal(before.rate, 0.5);
  assert.ok(before.evidence.some(({ status }) => status === 'missed'));
  assertSuccess(invoke('demo', '--out', out));
  assert.deepEqual(summarize(), first);
});

test('init drafts only the selected Markdown blocks and protects the catalog', (t) => {
  const project = scratch(t);
  const out = join(project, 'catalog.json');
  writeFileSync(join(project, 'AGENTS.md'), [
    '# Instructions',
    '',
    'Run the focused test first.',
    'Record the observed outcome.',
    '',
    '- Run broader tests before delivery.',
    '',
    '```text',
    'This example is not an instruction.',
    '```',
    '',
    '    node --test checks/example.mjs',
    '    This indented example is a code block too.',
    '',
  ].join('\n'));
  writeFileSync(join(project, 'notes.md'), 'Use a temporary folder.\n');
  const args = ['init', '--project', project, '--out', out,
    '--file', 'AGENTS.md', '--file', 'notes.md'];

  const run = invoke(...args);
  assert.ifError(run.error);
  assert.ok(existsSync(out), 'init must write the draft catalog');
  assertSuccess(run);
  const catalogText = readFileSync(out, 'utf8');
  const { documents } = JSON.parse(catalogText);
  assert.deepEqual(documents.map(({ path }) => path).sort(), ['AGENTS.md', 'notes.md']);
  const instructions = documents.find(({ path }) => path === 'AGENTS.md');
  assert.ok(instructions.revision);
  assert.match(instructions.text, /Run the focused test first/);
  assert.deepEqual(instructions.sections.map(({ start, end, detector }) => [start, end, detector]), [
    [3, 4, null],
    [6, 6, null],
  ]);
  assert.ok(instructions.sections.every(({ id }) => typeof id === 'string' && id.length));
  assert.notEqual(invoke(...args).status, 0);
  assert.equal(readFileSync(out, 'utf8'), catalogText);
});
