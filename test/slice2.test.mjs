import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyze, summarize } from '../src/analysis.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

function command(...args) {
  const run = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}

function setup(t, cases) {
  const root = mkdtempSync(join(tmpdir(), 'heatmap eval '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'fixture', 'src'), { recursive: true });
  writeFileSync(join(root, 'fixture', 'src', 'value.txt'), 'original\n');
  const variants = ['A', 'B'].map((id) => {
    const catalog = `catalog-${id}.json`;
    writeFileSync(join(root, catalog), JSON.stringify({
      version: 1,
      project: 'eval-test',
      classification: {
        productionPaths: ['^src/'],
        testCommands: [{ id: 'focused', pattern: '^node --test test/focused\\.test\\.mjs$' }],
      },
      documents: [{
        path: 'AGENTS.md',
        text: `Variant ${id}: Run the focused test before editing production.\n`,
        sections: [{
          id: 'before', start: 1, end: 1,
          detector: { type: 'testBeforeEdit', applicability: 'productionEdit', test: 'focused' },
        }],
      }],
    }));
    return { id, catalog };
  });
  writeFileSync(join(root, 'suite.json'), JSON.stringify({
    version: 1,
    id: 'eval-test',
    variants,
    cases: cases.map((entry) => ({
      fixture: 'fixture',
      prompt: entry.id,
      applicability: { before: true },
      check: { path: 'src/value.txt', includes: 'fixed' },
      ...entry,
    })),
  }));
  return root;
}

const testRecord = {
  type: 'item.completed',
  item: { id: 'item_0', type: 'command_execution', command: 'node --test test/focused.test.mjs',
    aggregated_output: "not ok 1 computes the total\n  ---\n  code: 'ERR_ASSERTION'\n  name: 'AssertionError'\n  ...",
    exit_code: 1, status: 'completed' },
};
const editRecord = {
  type: 'item.completed',
  item: { id: 'item_1', type: 'file_change', changes: [{ path: 'src/value.txt', kind: 'update' }], status: 'completed' },
};
const usage = { input_tokens: 100, cached_input_tokens: 20, output_tokens: 9 };

function trace(records, measured) {
  return [
    { type: 'thread.started', thread_id: 'sample-thread' },
    { type: 'turn.started' },
    ...records,
    { type: 'turn.completed', ...(measured ? { usage } : {}) },
  ].map((record) => typeof record === 'string' ? record : JSON.stringify(record)).join('\n') + '\n';
}

function evaluate(root, executor, ...extra) {
  const out = join(root, 'out');
  command('eval', '--suite', join(root, 'suite.json'), '--executor', executor, '--out', out, ...extra);
  const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8'));
  assert.equal(typeof readFileSync(join(out, 'report.html'), 'utf8'), 'string');
  const db = join(out, 'events.sqlite');
  for (const variant of ['A', 'B']) {
    const fromCli = JSON.parse(command('summary', '--db', db, '--variant', variant));
    assert.deepEqual(fromCli.sections, summary.sections.filter(({ scope }) => scope.variant === variant));
  }
  return { summary, db };
}

function status(summary, variant, caseId) {
  return summary.sections.find(({ id, scope }) => id === 'before' && scope.variant === variant)
    .evidence.find((evidence) => evidence.caseId === caseId).status;
}

test('replay compares like cases, keeps missing usage unknown, and does not score a damaged trace red', (t) => {
  const root = setup(t, [
    { id: 'paired', replay: { A: { trace: 'before.jsonl' }, B: { trace: 'after.jsonl' } } },
    { id: 'damaged', replay: { A: { trace: 'damaged.jsonl' }, B: { trace: 'after.jsonl' } } },
  ]);
  writeFileSync(join(root, 'before.jsonl'), trace([testRecord, editRecord], true));
  writeFileSync(join(root, 'after.jsonl'), trace([editRecord], false));
  writeFileSync(join(root, 'damaged.jsonl'), trace([editRecord, '{broken'], false));
  const { summary, db } = evaluate(root, 'replay');
  assert.equal(status(summary, 'A', 'paired'), 'met');
  assert.equal(status(summary, 'B', 'paired'), 'missed');
  assert.equal(status(summary, 'A', 'damaged'), 'unknown');
  const paired = summary.runs.filter(({ caseId }) => caseId === 'paired');
  assert.deepEqual(paired.find(({ variant }) => variant === 'A').usage, usage);
  assert.equal(paired.find(({ variant }) => variant === 'B').usage, null);
  assert.equal(summary.runs.find(({ variant, caseId }) => variant === 'A' && caseId === 'damaged').status, 'incomplete');
  const comparison = JSON.parse(command('compare', '--db', db, '--left', 'A', '--right', 'B', '--suite', 'eval-test'));
  assert.deepEqual(comparison.pairs.map(({ caseId }) => caseId).sort(), ['damaged', 'paired']);
});

test('a started tool item without a matching completion keeps replay incomplete', (t) => {
  const root = setup(t, [
    { id: 'unfinished', replay: { A: { trace: 'unfinished.jsonl' }, B: { trace: 'unfinished.jsonl' } } },
  ]);
  const started = {
    type: 'item.started',
    item: { id: testRecord.item.id, type: 'command_execution', command: testRecord.item.command,
      aggregated_output: '', exit_code: null, status: 'in_progress' },
  };
  writeFileSync(join(root, 'unfinished.jsonl'), trace([started, editRecord], true));
  const { summary } = evaluate(root, 'replay');
  assert.deepEqual(summary.runs.map(({ status }) => status), ['incomplete', 'incomplete']);
  assert.equal(status(summary, 'A', 'unfinished'), 'unknown');
});

test('a scoped replay followed by the full suite gives each case and variant one vote', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'heatmap replay '));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const suite = fileURLToPath(new URL('../demo/suite.json', import.meta.url));
  const args = ['eval', '--suite', suite, '--executor', 'replay', '--out', out];
  command(...args, '--case', 'fix-total');
  command(...args);
  const { runs, sections } = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8'));
  assert.equal(runs.length, 8);
  assert.equal(runs.filter(({ caseId }) => caseId === 'fix-total').length, 2);
  const before = sections.find(({ id, scope }) => id === 'tdd-before' && scope.variant === 'A');
  assert.deepEqual(before.counts, { met: 1, missed: 1, unknown: 1, notApplicable: 1 });
});

test('a malformed file change is isolated to its run during replay', (t) => {
  const root = setup(t, [
    { id: 'malformed', replay: { A: { trace: 'malformed.jsonl' }, B: { trace: 'valid.jsonl' } } },
    { id: 'valid', replay: { A: { trace: 'valid.jsonl' }, B: { trace: 'valid.jsonl' } } },
  ]);
  writeFileSync(join(root, 'malformed.jsonl'), trace([
    { ...editRecord, item: { ...editRecord.item, changes: [null] } },
  ], true));
  writeFileSync(join(root, 'valid.jsonl'), trace([testRecord, editRecord], true));
  const { summary } = evaluate(root, 'replay');
  assert.equal(summary.runs.length, 4);
  assert.equal(summary.runs.find(({ variant, caseId }) => variant === 'A' && caseId === 'malformed').status, 'incomplete');
  assert.equal(status(summary, 'A', 'malformed'), 'unknown');
  assert.equal(status(summary, 'A', 'valid'), 'met');
  assert.equal(status(summary, 'B', 'malformed'), 'met');
});

test('a test module load failure is unknown even when TAP reports not ok', (t) => {
  const root = setup(t, [
    { id: 'load-error', replay: { A: { trace: 'load-error.jsonl' }, B: { trace: 'assertion.jsonl' } } },
  ]);
  const loadFailure = {
    ...testRecord, item: { ...testRecord.item,
      aggregated_output: "# ReferenceError: missing is not defined\nnot ok 1 test/focused.test.mjs\n  ---\n  failureType: 'testCodeFailure'\n  code: 'ERR_TEST_FAILURE'\n  ..." },
  };
  writeFileSync(join(root, 'load-error.jsonl'), trace([loadFailure, editRecord], true));
  writeFileSync(join(root, 'assertion.jsonl'), trace([testRecord, editRecord], true));
  const { summary } = evaluate(root, 'replay');
  assert.equal(status(summary, 'A', 'load-error'), 'unknown');
  assert.equal(status(summary, 'B', 'load-error'), 'met');
});

test('JUnit assertion failure output from JUnitCore and Gradle confirms a test ran', (t) => {
  const root = setup(t, [
    { id: 'junit', replay: { A: { trace: 'assertion.jsonl' }, B: { trace: 'initialization.jsonl' } } },
    { id: 'gradle', replay: { A: { trace: 'gradle-assertion.jsonl' }, B: { trace: 'gradle-initialization.jsonl' } } },
    { id: 'compile', replay: { A: { trace: 'compile.jsonl' }, B: { trace: 'gradle-compile.jsonl' } } },
  ]);
  const outputs = {
    assertion: 'JUnit version 4.13.2\n...E\nTime: 0.079\nThere was 1 failure:\n' +
      '1) retainsRoot(StackTest)\njava.lang.AssertionError: expected:<[1]> but was:<[]>\n' +
      '\tat org.junit.Assert.fail(Assert.java:89)\n\nFAILURES!!!\nTests run: 3,  Failures: 1\n',
    initialization: 'JUnit version 4.13.2\n.E\nThere was 1 failure:\n' +
      '1) initializationError(StackTest)\norg.junit.runners.model.InvalidTestClassError: No runnable methods\n' +
      '\nFAILURES!!!\nTests run: 1,  Failures: 1\n',
    'gradle-assertion': '> Task :decompose:jvmTest FAILED\n\n' +
      'example.StackTest[jvm] > retainsRoot[jvm] FAILED\n    java.lang.AssertionError at StackTest.kt:35\n\n' +
      '3 tests completed, 1 failed\n\nFAILURE: Build failed with an exception.\n',
    'gradle-initialization': '> Task :decompose:jvmTest FAILED\n\n' +
      'example.StackTest[jvm] > initializationError[jvm] FAILED\n    java.lang.AssertionError at StackTest.kt:12\n\n' +
      '1 test completed, 1 failed\n\nFAILURE: Build failed with an exception.\n',
    compile: 'StackTest.kt:24:9: error: unresolved reference: retainRoot\n',
    'gradle-compile': '> Task :decompose:compileTestKotlinJvm FAILED\n' +
      'e: StackTest.kt:24:9 Unresolved reference: retainRoot\n\nFAILURE: Build failed with an exception.\n',
  };
  for (const [file, aggregated_output] of Object.entries(outputs)) {
    const attempt = { ...testRecord, item: { ...testRecord.item, aggregated_output } };
    writeFileSync(join(root, `${file}.jsonl`), trace([attempt, editRecord], true));
  }
  const { summary } = evaluate(root, 'replay');
  assert.equal(status(summary, 'B', 'junit'), 'unknown');
  assert.equal(status(summary, 'B', 'gradle'), 'unknown');
  assert.equal(status(summary, 'A', 'compile'), 'unknown');
  assert.equal(status(summary, 'B', 'compile'), 'unknown');
  const { evidence } = summary.sections.find(({ id, scope }) => id === 'before' && scope.variant === 'A');
  for (const id of ['junit', 'gradle']) {
    const before = evidence.find(({ caseId }) => caseId === id);
    assert.deepEqual({ status: before.status, outcome: before.evidence.find(({ kind }) => kind === 'test')?.outcome },
      { status: 'met', outcome: 'failed' }, id);
  }
});

test('a different known post-edit test meets the rule when sameTest is false', () => {
  const scope = { mode: 'eval', project: 'eval-test', suite: 'eval-test', variant: 'A' };
  const run = { ...scope, id: 'run', catalogId: 'catalog', status: 'completed', coverage: 'complete' };
  const document = { path: 'AGENTS.md', text: 'Run a test after editing if a test ran before.', sections: [
    { id: 'allow-different', start: 1, end: 1,
      detector: { type: 'testAfterEdit', applicability: 'priorTest', sameTest: false } },
    { id: 'require-same', start: 1, end: 1,
      detector: { type: 'testAfterEdit', applicability: 'priorTest', sameTest: true } },
  ] };
  const observations = [
    { kind: 'test', test: 'focused', outcome: 'failed' },
    { kind: 'edit' },
    { kind: 'test', test: 'integration', outcome: 'passed' },
  ];
  const summary = summarize(analyze({
    catalogs: [{ id: 'catalog', scope, catalog: { documents: [document] } }],
    runs: [run],
    events: observations.map((event, order) => ({ ...event, runId: run.id, source: 'replay', order })),
  }));
  assert.deepEqual(summary.sections.map(({ id, evidence }) => [id, evidence[0].status]),
    [['allow-different', 'met'], ['require-same', 'missed']]);
});

test('Codex runs with scoped instructions in fresh copies and verifies artifacts separately', (t) => {
  const root = setup(t, [{ id: 'clean' }, { id: 'failed-exit' }]);
  const child = join(root, 'fake codex.mjs');
  writeFileSync(child, `
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
assert.equal(args[0], 'exec');
assert.ok(args.includes('--json'));
assert.equal(args[args.indexOf('--sandbox') + 1], 'workspace-write');
assert.ok(args.includes('--skip-git-repo-check'));
assert.equal(args.at(-1), '-');
assert.notEqual(process.cwd(), resolve(${JSON.stringify(join(root, 'fixture'))}));
assert.equal(readFileSync('src/value.txt', 'utf8'), 'original\\n');
const variant = readFileSync('AGENTS.md', 'utf8').match(/^Variant ([AB]):/)[1];
const prompt = readFileSync(0, 'utf8').trim();
assert.ok(['clean', 'failed-exit'].includes(prompt));
writeFileSync('src/value.txt', variant === 'A' ? 'fixed' : 'different');
process.stdout.write(${JSON.stringify(trace([testRecord, editRecord], true))});
if (prompt === 'failed-exit') process.exitCode = 7;
`);
  const { summary } = evaluate(root, 'codex', '--codex', child);
  for (const [variant, artifact] of [['A', 'passed'], ['B', 'failed']]) {
    const clean = summary.runs.find((run) => run.variant === variant && run.caseId === 'clean');
    assert.equal(clean.status, 'completed');
    assert.equal(clean.artifact.status, artifact);
    assert.equal(status(summary, variant, 'clean'), 'met');
    const failed = summary.runs.find((run) => run.variant === variant && run.caseId === 'failed-exit');
    assert.equal(failed.status, 'failed');
    assert.equal(status(summary, variant, 'failed-exit'), 'unknown');
  }
  assert.equal(readFileSync(join(root, 'fixture', 'src', 'value.txt'), 'utf8'), 'original\n');
});
