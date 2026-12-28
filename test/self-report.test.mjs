import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const skillPath = '.agents/skills/docs-review/SKILL.md';

function command(args, input) {
  const child = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', input });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr || child.stdout);
  return child.stdout;
}

function fixture(t, detector) {
  const project = mkdtempSync(join(tmpdir(), 'heatmap self-report '));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const catalog = join(project, 'catalog.json');
  const db = join(project, 'events.sqlite');
  const report = join(project, 'report.html');
  const documents = [
    { path: 'AGENTS.md', text: 'Remove repeated instructions from the documentation.\n', sections: [{ id: 'reduce', start: 1, end: 1, detector }] },
    { path: skillPath, skill: 'docs-review', text: 'Check the adjacent sections.\n',
      sections: [{ id: 'related', start: 1, end: 1 }] },
  ];
  mkdirSync(join(project, '.agents', 'skills', 'docs-review'), { recursive: true });
  function writeCatalog() {
    for (const { path, text } of documents) writeFileSync(join(project, path), text);
    writeFileSync(catalog, JSON.stringify({ version: 1, project: 'documentation', root: project, documents }));
  }
  writeCatalog();
  function hook(name, details = {}, enabled = true) {
    return JSON.parse(command(['hook', '--project', project, '--catalog', catalog, '--db', db,
      ...(enabled ? ['--self-report'] : [])], JSON.stringify({
      hook_event_name: name, session_id: 'documentation-session', turn_id: 'documentation-turn', cwd: project, ...details,
    })));
  }
  return {
    hook, db, documents, writeCatalog,
    configuration(enabled) {
      return JSON.parse(command(['hook-config', '--project', project, '--catalog', catalog, '--db', db,
        ...(enabled ? ['--self-report'] : [])]));
    },
    summary: () => JSON.parse(command(['summary', '--db', db])),
    exportReport() {
      command(['report', '--db', db, '--out', report]);
      return JSON.parse(readFileSync(report, 'utf8').match(/<script type="application\/json" id="snapshot">([\s\S]*?)<\/script>/)[1]);
    },
  };
}

function reportToken(reply) {
  const context = reply.hookSpecificOutput?.additionalContext;
  const match = /reportToken:\s*([a-f0-9]{32})\b/.exec(context ?? '');
  assert.ok(match, 'Codex receives a scoped reporting token in its context');
  return match[1];
}

function mcp(db, requests, enabled = true) {
  const input = [
    { method: 'initialize', id: 1, params: { protocolVersion: '2025-11-25', capabilities: {},
      clientInfo: { name: 'heatmap-self-report-test', version: '1' } } },
    { method: 'notifications/initialized' },
    ...requests.map((request, index) => ({ id: index + 2, ...request })),
  ].map((request) => JSON.stringify({ jsonrpc: '2.0', ...request })).join('\n') + '\n';
  const replies = command(['mcp', '--db', db, ...(enabled ? ['--self-report'] : [])], input)
    .trim().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.deepEqual(replies.map(({ id }) => id), [1, ...requests.map((_, index) => index + 2)]);
  return replies.slice(1);
}

function submit(reportToken, entries, extra = {}) {
  return { method: 'tools/call', params: { name: 'record_rule_usage', arguments: { reportToken, entries, ...extra } } };
}

function documentationClaim(summary, action) {
  const { path, id, revision } = summary().sections.find(({ path }) => path === 'AGENTS.md');
  return { action, artifact: 'docs/guide.md#start', references: [{ path, id, revision }] };
}

test('a report pins rule and skill references and remains visible in the exported source map', (t) => {
  const { hook, db, documents, summary, writeCatalog, exportReport } = fixture(t);
  const token = reportToken(hook('UserPromptSubmit'));
  const [listed, mapped] = mcp(db, [{ method: 'tools/list' }, { method: 'tools/call', params: { name: 'map_summary' } }]);
  assert.ok(listed.result.tools.some(({ name }) => name === 'record_rule_usage'));
  const references = mapped.result.structuredContent.sections.map(({ path, id, revision }) => ({ path, id, revision }));
  assert.deepEqual(references.map(({ id }) => id), ['reduce', 'related']);
  assert.ok(references.every(({ revision }) => /^[a-f0-9]{64}$/.test(revision)));

  const action = 'Removed a duplicate startup instruction.';
  const artifact = 'docs/guide.md#start';
  const claim = { action, artifact, references };
  const staleReference = { ...references[0], revision: '0'.repeat(64) };
  documents[0].text = 'Revised rule.\n';
  writeCatalog();
  const [invalid, forged, accepted] = mcp(db, [
    submit(token, [{ ...claim, references: [staleReference] }]),
    submit(token, [claim], { actor: 'someone-else' }),
    submit(token, [claim]),
    submit(token, [{ ...claim, action: 'Replaced an accepted report.' }]),
  ]);
  assert.ok(invalid.error ?? invalid.result?.isError, 'a report cannot target an unknown revision');
  assert.ok(forged.error ?? forged.result?.isError, 'the model cannot set the actor identity');
  assert.ok(accepted.result && !accepted.result.isError, JSON.stringify(accepted));
  assert.notEqual(hook('Stop').decision, 'block');

  const recorded = summary();
  const [selfReport] = recorded.runs[0].selfReports;
  assert.equal(recorded.runs[0].selfReports.length, 1);
  assert.deepEqual({ actor: selfReport.actor, status: selfReport.status, entries: selfReport.entries },
    { actor: null, status: 'reported', entries: [claim] });
  for (const reference of references) {
    const section = recorded.sections.find(({ path, id }) => path === reference.path && id === reference.id);
    assert.equal(section.revision, reference.revision);
    assert.deepEqual(section.selfReports.map(({ actor, action, artifact }) => ({ actor, action, artifact })),
      [{ actor: null, action, artifact }]);
  }
  const html = exportReport();
  assert.equal(html.documents.find(({ path }) => path === 'AGENTS.md').text, 'Remove repeated instructions from the documentation.\n');
  const skill = html.documents.find(({ path }) => path === skillPath);
  assert.equal(skill.text, 'Check the adjacent sections.\n');
  assert.equal(skill.sections[0].selfReports[0].action, action);
  const [exported] = html.runs[0].selfReports;
  assert.equal(exported.entryCount, 1);
  assert.equal(Object.hasOwn(exported, 'entries'), false, 'run metadata must not repeat full claims from sections');
  assert.ok(!JSON.stringify(html).includes(token), 'the reporting token must not be exported');
});

test('each agent reports independently and one reminder distinguishes missing from an empty report', (t) => {
  const { hook, db, summary } = fixture(t);
  const rootToken = reportToken(hook('UserPromptSubmit'));
  const subagent = { agent_id: 'reviewer-1', agent_type: 'reviewer' };
  const childToken = reportToken(hook('SubagentStart', subagent));
  assert.notEqual(rootToken, childToken);
  const [child] = mcp(db, [submit(childToken, [])]);
  assert.ok(child.result && !child.result.isError, JSON.stringify(child));
  assert.notEqual(hook('SubagentStop', subagent).decision, 'block');
  assert.equal(hook('Stop').decision, 'block', 'the child’s report cannot satisfy the parent check');
  assert.notEqual(hook('Stop', { stop_hook_active: true }).decision, 'block');
  const reports = summary().runs[0].selfReports;
  assert.equal(reports.length, 2);
  assert.deepEqual(reports.find(({ actor }) => actor === 'reviewer-1')?.entries, []);
  assert.equal(reports.find(({ actor }) => actor === 'reviewer-1')?.status, 'reported');
  assert.equal(reports.find(({ actor }) => actor === null)?.status, 'missing');
});

test('self-report enforcement and MCP writing are opt-in', (t) => {
  const { hook, db } = fixture(t);
  assert.deepEqual(hook('UserPromptSubmit', {}, false), {});
  assert.deepEqual(hook('Stop', {}, false), {});
  const [listed] = mcp(db, [{ method: 'tools/list' }], false);
  assert.deepEqual(listed.result.tools.map(({ name }) => name).sort(), ['compare_runs', 'map_summary', 'rule_evidence']);
});

test('SubagentStop completes only the child reporting turn', (t) => {
  const { hook, db, summary } = fixture(t, { type: 'testBeforeEdit', applicability: 'productionEdit' });
  const mainToken = reportToken(hook('UserPromptSubmit'));
  const child = { turn_id: 'documentation-child-turn', agent_id: 'reviewer-1', agent_type: 'reviewer' };
  const childToken = reportToken(hook('SubagentStart', child));
  const replies = mcp(db, [submit(mainToken, []), submit(childToken, [])]);
  assert.ok(replies.every(({ result }) => result && !result.isError), JSON.stringify(replies));
  assert.notEqual(hook('SubagentStop', child).decision, 'block');

  const runsByTurn = () => Object.fromEntries(summary().runs.map((run) => [run.turnId, run]));
  const intermediate = runsByTurn();
  assert.equal(intermediate['documentation-turn'].status, 'incomplete');
  assert.equal(intermediate[child.turn_id].status, 'completed');
  assert.notEqual(hook('Stop').decision, 'block');

  const completed = runsByTurn();
  assert.deepEqual(Object.keys(completed).sort(), [child.turn_id, 'documentation-turn']);
  for (const [turn, actor] of [['documentation-turn', null], [child.turn_id, child.agent_id]]) {
    assert.equal(completed[turn].status, 'completed');
    const [{ actor: author, entries }] = completed[turn].selfReports;
    assert.equal(author, actor);
    assert.deepEqual(entries, []);
  }
  const [rule] = summary().sections.filter(({ id }) => id === 'reduce');
  assert.deepEqual(rule.evidence.map(({ runId }) => runId), [completed['documentation-turn'].id]);
});

test('opt-in hook configuration extends the Codex lifecycle synchronously', (t) => {
  const { configuration } = fixture(t);
  const legacy = configuration(false);
  assert.deepEqual(Object.keys(legacy.hooks).sort(), ['PostToolUse', 'Stop']);
  const enabled = configuration(true);
  assert.deepEqual(Object.keys(enabled.hooks).sort(), ['Interrupt', 'PostToolUse', 'Stop', 'SubagentStart', 'SubagentStop', 'UserPromptSubmit']);
  for (const event of ['UserPromptSubmit', 'SubagentStart', 'Stop', 'SubagentStop', 'Interrupt']) {
    const handlers = enabled.hooks[event].flatMap(({ hooks }) => hooks);
    assert.ok(handlers.length > 0);
    assert.ok(handlers.every(({ command, async }) => command.includes('--self-report') && async !== true),
      `${event} must finish before Codex can use its instruction or decision`);
  }
});

test('a repeated initial Stop preserves the reporting continuation', (t) => {
  const { hook, db, summary } = fixture(t);
  const token = reportToken(hook('UserPromptSubmit'));
  assert.equal(hook('Stop', { stop_hook_active: false }).decision, 'block');
  hook('Stop', { stop_hook_active: false });

  const [reported] = mcp(db, [submit(token, [])]);
  assert.ok(reported.result && !reported.result.isError, JSON.stringify(reported));
  assert.notEqual(hook('Stop', { stop_hook_active: true }).decision, 'block');
  const [run] = summary().runs;
  assert.equal(run.status, 'completed');
  assert.equal(run.selfReports[0].status, 'reported');
});

test('a saved draft survives MCP exit and Interrupt at the AGENTS.md section', (t) => {
  const { hook, db, summary, exportReport } = fixture(t);
  const token = reportToken(hook('UserPromptSubmit'));
  const claim = documentationClaim(summary, 'Removed a duplicate in the startup instructions.');
  const [saved] = mcp(db, [submit(token, [claim], { finalize: false })]);
  assert.ok(saved.result && !saved.result.isError, 'MCP accepts an incremental record: ' + JSON.stringify(saved));

  // Both the summary and the exported map reopen SQLite in their own processes.
  assert.deepEqual(summary().runs[0].selfReports[0], { actor: null, status: 'draft', entries: [claim] });
  assert.equal(exportReport().runs[0].selfReports[0].status, 'draft');

  const [retried] = mcp(db, [submit(token, [claim], { finalize: false })]);
  assert.ok(retried.result && !retried.result.isError, JSON.stringify(retried));
  assert.deepEqual(hook('Interrupt'), {});
  const [run] = summary().runs;
  assert.equal(run.status, 'incomplete');
  assert.deepEqual(run.selfReports, [{ actor: null, status: 'incomplete', entries: [claim] }]);

  const html = exportReport();
  assert.deepEqual(html.runs[0].selfReports, [{ actor: null, status: 'incomplete', entryCount: 1 }]);
  const document = html.documents.find(({ path }) => path === 'AGENTS.md');
  assert.equal(document.text, 'Remove repeated instructions from the documentation.\n');
  assert.deepEqual(document.sections[0].selfReports.map(({ action, artifact }) => ({ action, artifact })),
    [{ action: claim.action, artifact: claim.artifact }]);

  const [late] = mcp(db, [submit(token, [documentationClaim(summary, 'Logged an action after interruption.')], { finalize: false })]);
  assert.ok(late.error ?? late.result?.isError, 'an interrupted report cannot accept a late append');
  assert.deepEqual(summary().runs[0].selfReports[0].entries, [claim]);
});

test('Interrupt before any append rejects a first report arriving late', (t) => {
  const { hook, db, summary } = fixture(t);
  const token = reportToken(hook('UserPromptSubmit'));
  const claim = documentationClaim(summary, 'The entry arrived after interruption.');
  assert.deepEqual(hook('Interrupt'), {});

  const [late] = mcp(db, [submit(token, [claim], { finalize: false })]);
  assert.ok(late.error ?? late.result?.isError, 'an interrupted turn rejects its first late append: ' + JSON.stringify(late));
  const snapshot = summary();
  assert.equal(snapshot.runs[0].status, 'incomplete');
  assert.equal(snapshot.sections.find(({ path }) => path === 'AGENTS.md').selfReports?.length ?? 0, 0);
});

test('a draft needs explicit finalization and keeps all previously saved claims', (t) => {
  const { hook, db, summary } = fixture(t);
  const token = reportToken(hook('UserPromptSubmit'));
  const first = documentationClaim(summary, 'Removed the first duplicate.');
  const second = documentationClaim(summary, 'Removed the second duplicate.');
  const [saved] = mcp(db, [submit(token, [first], { finalize: false })]);
  assert.ok(saved.result && !saved.result.isError, 'MCP accepts the first draft: ' + JSON.stringify(saved));
  assert.equal(hook('Stop').decision, 'block', 'Codex asks to close an existing draft');

  const [appended, closed] = mcp(db, [
    submit(token, [second], { finalize: false }),
    submit(token, [], { finalize: true }),
  ]);
  assert.ok([appended, closed].every(({ result }) => result && !result.isError), JSON.stringify([appended, closed]));
  assert.notEqual(hook('Stop', { stop_hook_active: true }).decision, 'block');
  const [run] = summary().runs;
  assert.equal(run.status, 'completed');
  assert.deepEqual(run.selfReports, [{ actor: null, status: 'reported', entries: [first, second] }]);

  const [late] = mcp(db, [submit(token, [documentationClaim(summary, 'Added an action after closing.')], { finalize: false })]);
  assert.ok(late.error ?? late.result?.isError, 'a finalized report cannot accept another append');
  assert.deepEqual(summary().runs[0].selfReports[0].entries, [first, second]);
});

test('explicit finalization rejects new claims after report closure', (t) => {
  const { hook, db, summary } = fixture(t);
  const token = reportToken(hook('UserPromptSubmit'));
  const first = documentationClaim(summary, 'Removed the first duplicate.');
  const second = documentationClaim(summary, 'Removed the second duplicate.');
  const accepted = mcp(db, [
    submit(token, [first], { finalize: false }),
    submit(token, [], { finalize: true }),
    submit(token, [], { finalize: true }),
    submit(token, [first], { finalize: true }),
  ]);
  assert.ok(accepted.every(({ result }) => result?.structuredContent?.recorded === true), JSON.stringify(accepted));

  const [late] = mcp(db, [submit(token, [second], { finalize: true })]);
  assert.ok(late.error ?? late.result?.isError, 'explicit closure rejects new claims: ' + JSON.stringify(late));
  assert.deepEqual(summary().runs[0].selfReports, [{ actor: null, status: 'reported', entries: [first] }]);
});

test('a second Stop without finalization preserves the unfinished report', (t) => {
  const { hook, db, summary } = fixture(t);
  const token = reportToken(hook('UserPromptSubmit'));
  const claim = documentationClaim(summary, 'Completed the first step.');
  const [saved] = mcp(db, [submit(token, [claim], { finalize: false })]);
  assert.ok(saved.result && !saved.result.isError, 'MCP accepts the partial report: ' + JSON.stringify(saved));
  assert.equal(hook('Stop').decision, 'block');
  assert.notEqual(hook('Stop', { stop_hook_active: true }).decision, 'block');
  assert.deepEqual(summary().runs[0].selfReports, [{ actor: null, status: 'incomplete', entries: [claim] }]);
});

test('rule_evidence pages claims separately from observed evidence', (t) => {
  const { hook, db, summary } = fixture(t);
  const rootToken = reportToken(hook('UserPromptSubmit'));
  const child = { agent_id: 'reviewer-1', agent_type: 'reviewer' };
  const childToken = reportToken(hook('SubagentStart', child));
  const { path, id, revision } = summary().sections.find(({ id }) => id === 'reduce');
  const claim = (action) => [{ action, artifact: 'docs/guide.md', references: [{ path, id, revision }] }];
  const read = (offset, limit) => ({ method: 'tools/call', params: {
    name: 'rule_evidence', arguments: { id, offset, limit },
  } });
  const [, , full, second] = mcp(db, [
    submit(rootToken, claim('Removed a duplicate.')),
    submit(childToken, claim('Checked the adjacent section.')),
    read(0, 10), read(1, 1),
  ]);
  const all = full.result.structuredContent.sections[0].selfReports;
  assert.equal(new Set(all.map(({ action }) => action)).size, 2);
  const page = second.result.structuredContent;
  assert.deepEqual(page.sections[0].selfReports, all.slice(1));
  assert.deepEqual(page.selfReportsPage, { offset: 1, limit: 1, total: 2, nextOffset: null });
  assert.equal(page.page.total, 0, 'self-reports do not change observed evidence pagination');
});
