import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

const fakeCodex = String.raw`
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zstdCompressSync } from 'node:zlib';

const root = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const thread = '00000000-0000-4000-8000-000000000001';
const subagent = '00000000-0000-4000-8000-000000000002';
const turn = 'runtime-turn';
const childTurn = 'subagent-turn';
const execution = (started_seq, ended_seq, status = 'completed') => ({ started_seq, ended_seq, status });
const cellId = 'code_cell:opaque';
const request = {
  type: 'exec_command',
  command: ['C:/Program Files/PowerShell/7/pwsh.exe', '-Command', 'node --test focused.test.mjs'],
  display_command: 'C:/Program Files/PowerShell/7/pwsh.exe -Command node --test focused.test.mjs',
  cwd: process.cwd(),
};

if (args[0] === 'exec') {
  assert.ok(args.includes('--json'));
  const capture = process.env.CODEX_ROLLOUT_TRACE_ROOT;
  assert.ok(capture, 'runtime mode supplies the temporary capture root to Codex');
  writeFileSync(join(root, 'capture.txt'), capture);
  const bundle = join(capture, 'trace-00000000-0000-4000-8000-000000000003-' + thread);
  mkdirSync(join(bundle, 'payloads'), { recursive: true });
  writeFileSync(join(bundle, 'manifest.json'), JSON.stringify({ schema_version: 3, root_thread_id: thread }));
  const custodian = { thread_id: thread, started_by_codex_turn_id: turn };
  const nested = { ...custodian, requester: { type: 'code_cell', code_cell_id: cellId } };
  const rawId = 'raw_payload:1';
  const malformedId = 'raw_payload:2';
  const malformed = existsSync(join(root, 'malformed-patch-record'));
  const recordIds = malformed ? [malformedId, rawId] : [rawId];
  const call = (owner, id, operation, status) => ({
    ...owner, tool_call_id: id, kind: { type: 'exec_command' },
    terminal_operation_id: operation, execution: status,
  });
  const operation = (id, callId, status, exit_code, stdout) => ({
    operation_id: id, tool_call_id: callId, terminal_id: null, request,
    kind: 'exec_command', execution: status, result: { exit_code, stdout, stderr: '' },
  });
  const state = {
    schema_version: Number(readFileSync(join(root, 'schema.txt'), 'utf8')),
    root_thread_id: thread, recording_status: 'complete', status: 'completed',
    threads: {
      [thread]: { thread_id: thread, origin: { type: 'root' }, agent_path: '/root' },
      [subagent]: { thread_id: subagent, agent_path: '/root/verify',
        origin: { type: 'spawned', parent_thread_id: thread, spawn_edge_id: 'edge:spawn' } },
    },
    codex_turns: {
      [turn]: { codex_turn_id: turn, thread_id: thread, execution: execution(1, 15) },
      [childTurn]: { codex_turn_id: childTurn, thread_id: subagent, execution: execution(9, 14) },
    },
    code_cells: { [cellId]: {
      code_cell_id: cellId, thread_id: thread, codex_turn_id: turn, execution: execution(2, 9),
      nested_tool_call_ids: ['first', 'patch'], wait_tool_call_ids: [],
    } },
    tool_calls: {
      opaque: { ...custodian, tool_call_id: 'opaque', kind: { type: 'other', name: 'exec' },
        requester: { type: 'model' }, started_code_cell_id: cellId, execution: execution(2, 9) },
      first: call(nested, 'first', 'terminal_operation:1', execution(3, 5)),
      patch: { ...nested, tool_call_id: 'patch', kind: { type: 'apply_patch' },
        execution: execution(6, 8), raw_runtime_payload_ids: recordIds },
      second: call({ thread_id: subagent, started_by_codex_turn_id: childTurn, requester: { type: 'model' } },
        'second', 'terminal_operation:2', execution(10, 13)),
    },
    terminal_operations: {
      'terminal_operation:1': operation('terminal_operation:1', 'first', execution(4, 5, 'failed'),
        1, 'AssertionError: private-test-output'),
      'terminal_operation:2': operation('terminal_operation:2', 'second', execution(11, 12),
        0, 'private-test-output'),
    },
    raw_payloads: Object.fromEntries(recordIds.map((id) =>
      [id, { raw_payload_id: id, kind: { type: 'tool_runtime_event' }, shard: 1 }])),
  };
  const file = join(process.cwd(), 'src', 'value.txt');
  const payload = Buffer.from(JSON.stringify({
    call_id: 'patch', turn_id: turn, success: true, status: 'completed',
    changes: { [file]: { type: 'update', move_path: null, unified_diff: 'private-patch-body' } },
  }));
  const frame = (id, body) => {
    const tag = Buffer.from(id);
    const header = Buffer.alloc(10);
    header.writeUInt16LE(tag.length);
    header.writeBigUInt64LE(BigInt(body.length), 2);
    return Buffer.concat([header, tag, body]);
  };
  const records = malformed ? [frame(malformedId, Buffer.from('{'))] : [];
  records.push(frame(rawId, payload));
  writeFileSync(join(bundle, 'payloads', '000001.zst'), zstdCompressSync(Buffer.concat(records)));
  writeFileSync(join(bundle, 'state-fixture.json'), JSON.stringify(state));
  writeFileSync(file, 'fixed\n');
  const commandItem = (id, exit_code, aggregated_output) => ({
    id, type: 'command_execution', command: 'node --test focused.test.mjs',
    status: 'completed', exit_code, aggregated_output,
  });
  const items = existsSync(join(root, 'rich-jsonl')) ? [
    commandItem('before', 1, 'AssertionError: expected 2'),
    { id: 'edit', type: 'file_change', status: 'completed', changes: [{ path: 'src/value.txt', kind: 'update' }] },
    commandItem('after', 0, 'test passed'),
  ] : [{ id: 'opaque', type: 'tool_call', tool: 'exec' }];
  for (const event of [
    { type: 'thread.started', thread_id: thread },
    { type: 'turn.started' },
    ...items.map((item) => ({ type: 'item.completed', item })),
    { type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 9 } },
  ]) console.log(JSON.stringify(event));
} else {
  assert.deepEqual(args.slice(0, 2), ['debug', 'trace-reduce']);
  const option = args.findIndex((value) => value === '-o' || value === '--output');
  const bundle = args.slice(2).find((_, index) => ![option - 2, option - 1].includes(index));
  assert.ok(bundle, 'the reducer receives a bundle directory');
  const output = option === -1 ? join(bundle, 'state.json') : args[option + 1];
  writeFileSync(output, readFileSync(join(bundle, 'state-fixture.json')));
}
`;

function run(t, schemaVersion, { malformedPatchRecord = false, richJsonl = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'heatmap runtime eval '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'fixture', 'src'), { recursive: true });
  writeFileSync(join(root, 'fixture', 'src', 'value.txt'), 'original\n');
  writeFileSync(join(root, 'schema.txt'), String(schemaVersion));
  if (malformedPatchRecord) writeFileSync(join(root, 'malformed-patch-record'), '');
  if (richJsonl) writeFileSync(join(root, 'rich-jsonl'), '');
  writeFileSync(join(root, 'codex.mjs'), fakeCodex);
  writeFileSync(join(root, 'catalog.json'), JSON.stringify({
    version: 1, project: 'runtime-eval',
    classification: {
      productionPaths: ['^src/'],
      testCommands: [{ id: 'focused', pattern: '^node --test focused\\.test\\.mjs$' }],
    },
    documents: [{ path: 'AGENTS.md', text: 'Run the focused test before and after production edits.\n',
      sections: ['before', 'after'].map((id) => ({
        id, start: 1, end: 1, detector: { test: 'focused', applicability: 'productionEdit',
          type: id === 'before' ? 'testBeforeEdit' : 'testAfterEdit' },
      })) }],
  }));
  writeFileSync(join(root, 'suite.json'), JSON.stringify({
    version: 1, id: 'runtime-eval', variants: [{ id: 'A', catalog: 'catalog.json' }],
    cases: [{ id: 'opaque-exec', fixture: 'fixture', prompt: 'Correct the value.',
      check: { path: 'src/value.txt', equals: 'fixed\n' } }],
  }));
  const out = join(root, 'out');
  const child = spawnSync(process.execPath, [cli, 'eval', '--suite', join(root, 'suite.json'),
    '--executor', 'codex', '--codex', join(root, 'codex.mjs'), '--runtime-trace', '--out', out],
  { encoding: 'utf8' });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  const capture = readFileSync(join(root, 'capture.txt'), 'utf8');
  assert.equal(existsSync(capture), false, 'the temporary capture is removed after eval');
  return { out, summary: JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')) };
}

test('opt-in Codex runtime capture resolves tests around a production edit inside an opaque tool call', (t) => {
  const { out, summary } = run(t, 4);
  const [attempt] = summary.runs;
  assert.equal(attempt.status, 'completed');
  assert.deepEqual(attempt.usage, { input_tokens: 100, output_tokens: 9 });
  assert.equal(attempt.artifact.status, 'passed');
  const byId = Object.fromEntries(summary.sections.map(({ id, evidence }) => [id, evidence[0]]));
  assert.equal(byId.before.status, 'met');
  assert.equal(byId.after.status, 'met');
  assert.deepEqual(byId.before.evidence.map(({ kind, outcome }) => [kind, outcome]), [
    ['test', 'failed'], ['edit', undefined],
  ]);
  assert.deepEqual(byId.after.evidence.map(({ kind, outcome }) => [kind, outcome]), [
    ['edit', undefined], ['test', 'passed'],
  ]);
  for (const file of ['events.sqlite', 'report.html']) {
    const saved = readFileSync(join(out, file));
    for (const rawValue of ['private-test-output', 'private-patch-body', 'C:/Program Files/PowerShell/7/pwsh.exe']) {
      assert.equal(saved.includes(rawValue), false, rawValue + ' must not be persisted in ' + file);
    }
  }
});

test('unsupported reduced runtime schema leaves the opaque JSONL run unscored', (t) => {
  const { summary } = run(t, 99);
  const [attempt] = summary.runs;
  assert.equal(attempt.status, 'completed');
  assert.equal(attempt.coverage, 'partial');
  assert.deepEqual(attempt.usage, { input_tokens: 100, output_tokens: 9 });
  assert.equal(attempt.artifact.status, 'passed');
  assert.deepEqual(summary.sections.map(({ evidence }) => evidence[0].status), ['unknown', 'unknown']);
});

test('a malformed patch record does not hide a later completed patch in its shard', (t) => {
  const { summary } = run(t, 4, { malformedPatchRecord: true });
  assert.deepEqual(summary.sections.map(({ evidence }) => evidence[0].status), ['met', 'met']);
});

test('unsupported runtime capture does not prove a JSONL test preceded the first edit', (t) => {
  const { summary } = run(t, 99, { richJsonl: true });
  assert.equal(summary.runs[0].coverage, 'partial');
  assert.deepEqual(summary.sections.map(({ evidence }) => evidence[0].status), ['unknown', 'met']);
});
