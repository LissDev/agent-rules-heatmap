import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkReportOutput } from '../src/report.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

function invoke(cwd, ...args) {
  const child = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
  assert.ifError(child.error);
  return child;
}

function command(cwd, ...args) {
  const child = invoke(cwd, ...args);
  assert.equal(child.status, 0, child.stderr || child.stdout);
  return child.stdout;
}

test('project CLI retains exact-section drafts and rejects tokens outside the active project connection', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'heatmap project '));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const project = join(scratch, 'first', 'docs project');
  const other = join(scratch, 'second', 'docs project');
  const nested = join(project, 'notes');
  const skill = join(scratch, 'review skill', 'SKILL.md');
  mkdirSync(nested, { recursive: true });
  mkdirSync(other, { recursive: true });
  mkdirSync(join(scratch, 'review skill'));
  writeFileSync(join(project, 'AGENTS.md'), 'Check setup instructions.\n\nCheck troubleshooting instructions.\n');
  writeFileSync(join(other, 'AGENTS.md'), 'Run the other project checks.\n');
  writeFileSync(skill, 'Check related documentation.\n');
  writeFileSync(join(project, 'notes.md'), 'Do not include unselected Markdown.\n');

  const connect = (dir, mode, ...args) => command(scratch, 'connect', '--project', dir, '--mode', mode, ...args);
  const usage = (operation, token, ...args) => ['usage', operation, '--token', token, ...args];
  const status = (cwd, ...args) => JSON.parse(command(cwd, 'status', ...args));
  const report = (dir) => {
    const out = join(dir, 'report.html');
    command(scratch, 'report', '--project', dir, '--out', out);
    const snapshot = /<script type="application\/json" id="snapshot">([\s\S]*?)<\/script>/.exec(readFileSync(out, 'utf8'));
    assert.ok(snapshot, 'the project report contains the source map snapshot');
    return JSON.parse(snapshot[1]);
  };
  const start = () => {
    const { reportToken } = JSON.parse(command(nested, 'usage', 'start', '--client', 'shell-client'));
    assert.ok(typeof reportToken === 'string' && reportToken.length > 0);
    return reportToken;
  };

  connect(project, 'manual', '--file', skill);
  connect(other, 'auto', '--client', 'codex');
  const initial = status(nested);
  assert.equal(initial.enabled, true);
  assert.equal(initial.mode, 'manual');
  const isolated = status(scratch, '--project', other);
  assert.equal(isolated.enabled, true);
  assert.equal(isolated.mode, 'auto');

  const token = start();
  const { sections } = JSON.parse(command(nested, ...usage('sections', token)));
  assert.equal(sections.length, 3, 'two project rules and one explicitly selected external section');
  const rules = sections.filter(({ path }) => path === 'AGENTS.md');
  assert.equal(rules.length, 2);
  assert.notEqual(rules[0].id, rules[1].id);
  const external = sections.find(({ path }) => /(?:^|[/\\])SKILL\.md$/.test(path));
  assert.ok(external, 'the external skill has a reference');
  assert.ok(sections.every(({ id, revision }) => id && revision));

  const action = 'Updated the setup checklist';
  const artifact = 'notes/setup.md';
  const entry = ['--action', action, '--artifact', artifact, '--ref', `${rules[0].path}#${rules[0].id}`,
    '--ref', `${external.path}#${external.id}`];
  const add = usage('add', token, ...entry);
  assert.notEqual(invoke(scratch, ...add, '--project', other).status, 0);
  assert.notEqual(invoke(nested, ...usage('add', token, '--action', action, '--artifact', artifact,
    '--ref', 'AGENTS.md#missing-section')).status, 0);
  command(nested, ...add);
  command(nested, ...add);

  const evidence = ({ documents }) => documents.flatMap(({ path, sections }) =>
    sections.flatMap(({ id, selfReports }) => (selfReports ?? []).map(({ action, artifact }) =>
      ({ path, id, action, artifact }))));
  const expected = [rules[0], external].map(({ path, id }) => ({ path, id, action, artifact }));
  const draft = report(project);
  assert.deepEqual(evidence(draft), expected);
  assert.ok(draft.runs.some(({ selfReports }) => selfReports?.some(({ status, entryCount }) =>
    status === 'draft' && entryCount === 1)));
  assert.deepEqual(evidence(report(other)), []);

  command(nested, 'disconnect');
  assert.equal(status(nested).enabled, false);
  assert.notEqual(invoke(nested, 'usage', 'start').status, 0);
  assert.notEqual(invoke(nested, ...add).status, 0);
  assert.deepEqual(evidence(report(project)), expected);
  assert.equal(status(other).enabled, true);

  connect(project, 'auto', '--client', 'codex', '--file', skill);
  assert.equal(status(nested).mode, 'auto');
  assert.notEqual(invoke(nested, ...add).status, 0);
  const empty = start();
  command(nested, ...usage('close', empty));
  assert.notEqual(invoke(nested, ...usage('add', empty, ...entry)).status, 0);
  const restored = report(project);
  assert.deepEqual(evidence(restored), expected);
  assert.ok(restored.runs.some(({ selfReports }) => selfReports?.some(({ status, entryCount }) =>
    status === 'reported' && entryCount === 0)));
});

test('new project turns see updated Markdown while an open turn keeps its pinned revision', (t) => {
  const project = mkdtempSync(join(tmpdir(), 'heatmap revision '));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const rules = join(project, 'AGENTS.md');
  writeFileSync(rules, 'Check the setup guide.\n');
  command(project, 'connect', '--mode', 'manual');
  const start = () => JSON.parse(command(project, 'usage', 'start')).reportToken;
  const section = (token) => JSON.parse(command(project, 'usage', 'sections', '--token', token)).sections[0];

  const openTurn = start();
  const first = section(openTurn);
  assert.equal(first.text, 'Check the setup guide.');
  writeFileSync(rules, 'Check the setup and troubleshooting guides.\n');
  const next = section(start());

  assert.equal(next.text, 'Check the setup and troubleshooting guides.');
  assert.notEqual(next.revision, first.revision);
  assert.deepEqual(section(openTurn), first);
});

test('report export refuses aliases of the project database', (t) => {
  const project = mkdtempSync(join(tmpdir(), 'heatmap output alias '));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  writeFileSync(join(project, 'AGENTS.md'), 'Verify the output.\n');
  command(project, 'connect', '--mode', 'manual');
  const database = join(project, '.agent-rules-heatmap', 'events.sqlite');
  const original = readFileSync(database);

  if (process.platform === 'win32') {
    const alias = join(project, '.agent-rules-heatmap', 'EVENTS.SQLITE');
    assert.notEqual(invoke(project, 'report', '--out', alias).status, 0);
    assert.deepEqual(readFileSync(database), original);
  }

  const hardLink = join(project, 'map.html');
  linkSync(database, hardLink);
  assert.notEqual(invoke(project, 'report', '--db', database, '--out', hardLink).status, 0);
  assert.deepEqual(readFileSync(database), original);
});

test('report export reserves uncreated SQLite sidecar names on macOS', (t) => {
  const project = mkdtempSync(join(tmpdir(), 'heatmap sidecar '));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const database = join(project, 'events.sqlite');
  writeFileSync(database, 'Fixture database path');
  const originalPlatform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  try {
    assert.throws(() => checkReportOutput(join(project, 'EVENTS.SQLITE-WAL'), database), /separate output file/);
    assert.throws(() => checkReportOutput(join(project, 'EVENTS.SQLITE-SHM'), database), /separate output file/);
  } finally {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  }
});
