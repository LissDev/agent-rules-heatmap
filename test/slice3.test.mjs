import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyze, summarize } from '../src/analysis.mjs';
import { loadCatalog } from '../src/catalog.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const example = new URL('../demo/catalog-a.json', import.meta.url);
const prompt = 'private-prompt-canary-731';
const toolText = 'private-tool-output-canary-732';
const foreignLog = 'ignored-log-canary-733';

function setup(t, beforeRemove) {
  const project = mkdtempSync(join(tmpdir(), 'heatmap \u043f\u0440\u043e\u0435\u043a\u0442 '));
  t.after(async () => {
    try {
      await beforeRemove?.();
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
  const catalog = join(project, '\u043a\u0430\u0442\u0430\u043b\u043e\u0433 \u043f\u0440\u043e\u0435\u043a\u0442\u0430.json');
  const db = join(project, '\u0441\u043e\u0431\u044b\u0442\u0438\u044f \u043f\u0440\u043e\u0435\u043a\u0442\u0430.sqlite');
  const draft = { ...JSON.parse(readFileSync(example, 'utf8')), project: 'live-project', root: project };
  writeFileSync(catalog, JSON.stringify(draft));
  for (const { path, text } of draft.documents) {
    const file = join(project, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return { project, catalog, db };
}

function invoke(args, input) {
  const run = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', input });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}

function hookCommand({ project, catalog, db }, payload) {
  const output = invoke(['hook', '--catalog', catalog, '--db', db], JSON.stringify({
    cwd: project,
    session_id: 'live-session',
    turn_id: 'live-turn',
    transcript_path: join(project, 'unused-transcript.jsonl'),
    ...payload,
  }));
  if (output.trim() || payload.hook_event_name === 'Stop') {
    const ack = JSON.parse(output);
    for (const field of ['decision', 'reason', 'hookSpecificOutput', 'systemMessage']) {
      assert.equal(ack[field], undefined, `hook acknowledgement must not send ${field}`);
    }
    assert.notEqual(ack.continue, false);
  }
}

function stop(paths) {
  hookCommand(paths, {
    hook_event_name: 'Stop',
    prompt,
    last_assistant_message: prompt,
    stop_hook_active: false,
  });
}

function summary({ db }) {
  return JSON.parse(invoke(['summary', '--db', db, '--mode', 'project', '--project', 'live-project']));
}

function checkArtifacts({ db }, report, canaries) {
  const conn = new DatabaseSync(db, { readOnly: true });
  try {
    const rows = ['catalogs', 'runs', 'events'].flatMap((table) =>
      conn.prepare(`SELECT payload FROM ${table}`).all().map(({ payload }) => payload)).join('\n');
    const html = readFileSync(report, 'utf8');
    for (const canary of canaries) {
      assert.ok(!rows.includes(canary), 'sensitive text must not appear in persisted metadata');
      assert.ok(!html.includes(canary), 'sensitive text must not appear in the report');
    }
  } finally {
    conn.close();
  }
}

test('hook config proposes local commands and a late hook refines a turn without exposing its contents', (t) => {
  const paths = setup(t);
  const { project, catalog, db } = paths;
  const config = JSON.parse(invoke(['hook-config', '--project', project, '--catalog', catalog, '--db', db]));
  for (const event of ['PostToolUse', 'Stop']) {
    const handler = config.hooks[event].flatMap((group) => group.hooks)
      .find(({ type }) => type === 'command');
    assert.equal(typeof handler.command, 'string');
    assert.match(handler.command, /\bhook\b/);
  }
  assert.equal(existsSync(join(project, '.codex')), false);
  assert.equal(existsSync(db), false);

  stop(paths);
  const before = summary(paths);
  const assessment = (snapshot) => snapshot.sections.find(({ id }) => id === 'tdd-before');
  assert.equal(before.runs.length, 1);
  assert.equal(assessment(before).unknownApplicability, 1);
  const report = join(project, 'report.html');
  invoke(['report', '--db', db, '--out', report]);
  const oldReport = readFileSync(report, 'utf8');

  const edit = {
    hook_event_name: 'PostToolUse',
    tool_use_id: 'edit-1',
    tool_name: 'apply_patch',
    tool_input: { command: '*** Begin Patch\n*** Update File: src/value.mjs\n@@\n-old\n+new\n*** End Patch\n' },
    tool_response: `Success. Updated the following files:\nM src/value.mjs\n${toolText}`,
  };
  const commandResults = [
    'Chunk ID: command-1\nWall time: 0.1 seconds\nProcess exited with code 0',
    'Exit code: 0',
  ];
  for (const [index, result] of commandResults.entries()) {
    hookCommand(paths, {
      hook_event_name: 'PostToolUse',
      tool_use_id: `test-${index + 1}`,
      tool_name: 'Bash',
      tool_input: { command: 'node --test checks/focused.mjs' },
      tool_response: `${result}\nOutput:\n${toolText}`,
    });
  }
  hookCommand(paths, edit);
  hookCommand(paths, edit);
  const after = summary(paths);
  assert.equal(after.runs.length, 1);
  const rule = assessment(after);
  assert.equal(rule.unknownApplicable, 1);
  assert.equal(rule.unknownApplicability, 0);
  assert.equal(rule.counts.missed, 0);
  const events = rule.evidence[0].evidence;
  assert.equal(events.filter(({ kind }) => kind === 'edit').length, 1);
  assert.deepEqual(events.filter(({ kind }) => kind === 'test').map(({ outcome }) => outcome),
    ['passed', 'passed']);
  invoke(['report', '--db', db, '--out', report]);
  assert.notEqual(readFileSync(report, 'utf8'), oldReport);
  checkArtifacts(paths, report, [prompt, toolText]);
});

test('a late edit uses the turn’s pinned catalog after the project catalog changes', (t) => {
  const paths = setup(t);
  stop(paths);
  const rule = (snapshot) => snapshot.sections.find(({ id }) => id === 'tdd-before');
  assert.equal(rule(summary(paths)).unknownApplicability, 1);

  const newCatalog = join(paths.project, 'new-catalog.json');
  const definitions = JSON.parse(readFileSync(paths.catalog, 'utf8'));
  definitions.classification.productionPaths = ['^different/'];
  writeFileSync(newCatalog, JSON.stringify(definitions));

  hookCommand({ ...paths, catalog: newCatalog }, {
    hook_event_name: 'PostToolUse',
    tool_use_id: 'late-edit',
    tool_name: 'apply_patch',
    tool_input: { command: '*** Begin Patch\n*** Update File: src/value.mjs\n@@\n-old\n+new\n*** End Patch\n' },
    tool_response: 'Success. Updated the following files:\nM src/value.mjs',
  });

  const assessment = rule(summary(paths));
  assert.equal(assessment.unknownApplicable, 1, 'the pinned catalog recognizes src/value.mjs as production');
  assert.equal(assessment.unknownApplicability, 0);
  assert.ok(assessment.evidence[0].evidence.some(({ kind }) => kind === 'edit'));
});

function waitForOtlp(child) {
  return new Promise((resolve, reject) => {
    let diagnostic = '';
    const timeout = setTimeout(() => reject(new Error(`OTLP startup timed out: ${diagnostic}`)), 8000);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (text) => {
      diagnostic += text;
      const url = diagnostic.match(/http:\/\/127\.0\.0\.1:\d+\/v1\/logs/)?.[0];
      if (url) {
        clearTimeout(timeout);
        resolve(url);
      }
    });
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    child.once('close', (code) => {
      clearTimeout(timeout);
      reject(new Error(`OTLP exited with ${code}: ${diagnostic}`));
    });
  });
}

function attributes(values) {
  return Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }));
}

function skillLog(type, time, session = 'live-session') {
  return {
    eventName: 'codex.skill_invocation',
    timeUnixNano: time,
    attributes: attributes({
      'event.name': 'codex.skill_invocation',
      'conversation.id': session,
      'turn.id': 'live-turn',
      'skill.name': 'focused-check',
      'skill.invocation_type': type,
    }),
  };
}

test('OTLP joins and deduplicates skill activations while a SQLite reader holds a snapshot', async (t) => {
  let reader;
  let stopReceiver;
  const paths = setup(t, async () => {
    try {
      reader?.close();
    } finally {
      await stopReceiver?.();
    }
  });
  const child = spawn(process.execPath, [cli, 'otlp', '--db', paths.db, '--port', '0'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const closed = once(child, 'close');
  stopReceiver = async () => {
    child.kill();
    await closed;
  };
  const url = await waitForOtlp(child);
  stop(paths);
  reader = new DatabaseSync(paths.db, { readOnly: true });
  const count = reader.prepare('SELECT count(*) AS size FROM events');
  reader.exec('BEGIN');
  const before = count.get().size;
  const explicit = skillLog('explicit', '1750000000000000001');
  const records = [
    explicit,
    skillLog('implicit', '1750000000000000002'),
    explicit,
    skillLog('explicit', '1750000000000000003', 'unlinked-session'),
    { eventName: 'codex.unrelated', attributes: attributes({ 'event.name': 'codex.unrelated' }),
      body: { stringValue: foreignLog } },
  ];
  const data = { resourceLogs: [{ scopeLogs: [{ logRecords: records }] }] };
  for (let delivery = 0; delivery < 2; delivery++) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(6000),
    });
    assert.ok(response.ok, await response.text());
  }
  assert.equal(count.get().size, before);
  reader.exec('COMMIT');
  assert.equal(count.get().size, before + 3);
  const live = summary(paths);
  assert.equal(live.runs.length, 1);
  assert.equal(live.pendingActivation, 1);
  assert.equal(live.activations[0].runs.length, 1);
  assert.deepEqual(live.activations[0].runs[0].types, ['explicit', 'implicit']);
  const report = join(paths.project, 'otlp-report.html');
  invoke(['report', '--db', paths.db, '--out', report]);
  checkArtifacts(paths, report, [prompt, foreignLog]);
});

test('eval binds an OTLP turn by session only when the run and turn are unambiguous', () => {
  const scope = { mode: 'eval', project: 'demo', suite: 'tdd-demo', variant: 'A' };
  const catalogs = [{ id: 'catalog-1', scope, catalog: loadCatalog(example) }];
  const run = {
    ...scope, id: 'run-1', catalogId: 'catalog-1', executor: 'codex', status: 'completed',
    sessionId: 'eval-session', usageCoverage: { turns: 1, fields: {} },
  };
  const activation = {
    id: 'activation-1', source: 'otlp', kind: 'skill', skill: 'focused-check', invocation: 'explicit',
    sessionId: 'eval-session', turnId: 'eval-turn',
  };
  const evaluate = (runs, events) => summarize(analyze({ catalogs, runs, events }));
  const single = evaluate([run], [activation]);
  assert.deepEqual(single.activations[0].runs.map(({ runId, types }) => ({ runId, types })),
    [{ runId: 'run-1', types: ['explicit'] }]);
  assert.equal(single.pendingActivation, 0);

  const twoTurns = evaluate([run], [activation, { ...activation, id: 'activation-2', turnId: 'another-turn' }]);
  assert.equal(twoTurns.activations[0].runs.length, 0);
  assert.equal(twoTurns.pendingActivation, 2);
  const twoRuns = evaluate([run, { ...run, id: 'run-2' }], [activation]);
  assert.equal(twoRuns.activations[0].runs.length, 0);
  assert.equal(twoRuns.pendingActivation, 1);
});
