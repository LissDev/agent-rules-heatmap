import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { within } from './catalog.mjs';
import { classifyCommand, classifyEdits, normalizedEvent } from './events.mjs';

const manifestLimit = 64 * 1024;
const stateLimit = 32 * 1024 * 1024;
const shardLimit = 16 * 1024 * 1024;
const patchLimit = 1024 * 1024;
const recordedTables = ['threads', 'codex_turns', 'code_cells', 'tool_calls', 'terminal_operations', 'raw_payloads'];

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readBoundedFile(file, limit) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('Unsupported runtime trace file');
  return readFileSync(file);
}

function selectBundle(capture, thread) {
  const matching = [];
  for (const entry of readdirSync(capture, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const bundle = join(capture, entry.name);
    try {
      const manifest = JSON.parse(readBoundedFile(join(bundle, 'manifest.json'), manifestLimit));
      if (manifest?.root_thread_id === thread) matching.push(bundle);
    } catch {
      // Other sessions can leave incomplete bundles in the capture directory.
    }
  }
  return matching.length === 1 ? matching[0] : undefined;
}

function executionOrder(execution) {
  const { started_seq: order, ended_seq: endOrder } = execution ?? {};
  if (Number.isSafeInteger(order) && Number.isSafeInteger(endOrder) && order >= 0 && endOrder >= order) {
    return { order, endOrder };
  }
}

function linkedThreads(threads, root) {
  const children = new Map();
  for (const [id, thread] of threads) {
    if (thread?.thread_id !== id || thread.origin?.type !== 'spawned') continue;
    const parent = thread.origin.parent_thread_id;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(id);
  }
  const linked = new Set([root]);
  for (const id of linked) for (const child of children.get(id) ?? []) linked.add(child);
  return linked;
}

function terminalCommand(argv) {
  if (!Array.isArray(argv) || !argv.length || argv.some((arg) => typeof arg !== 'string')) return;
  const executable = argv[0].split(/[\\/]/).at(-1);
  const flag = argv.at(-2)?.toLowerCase();
  if (/^(?:powershell|pwsh)(?:\.exe)?$/i.test(executable) && ['-command', '-c'].includes(flag) &&
      argv.slice(1, -2).every((arg) => /^-(?:nologo|noprofile|noninteractive)$/i.test(arg))) return argv.at(-1);
  if (/^(?:sh|bash|zsh)$/.test(executable) && argv.length === 3 && ['-c', '-lc'].includes(flag)) return argv.at(-1);
  if (argv.every((arg) => arg && !/\s/.test(arg))) return argv.join(' ');
}

function readPatchRecords(bundle, calls, references, linked) {
  const wantedByShard = new Map();
  for (const call of calls.values()) {
    if (!linked.has(call?.thread_id) || call.kind?.type !== 'apply_patch' ||
        !Array.isArray(call.raw_runtime_payload_ids)) continue;
    for (const id of call.raw_runtime_payload_ids) {
      const ref = references.get(id);
      if (!ref || ref.raw_payload_id !== id || ref.kind?.type !== 'tool_runtime_event' || ref.parts?.length ||
          !Number.isSafeInteger(ref.shard) || ref.shard < 1) continue;
      if (!wantedByShard.has(ref.shard)) wantedByShard.set(ref.shard, new Set());
      wantedByShard.get(ref.shard).add(id);
    }
  }
  const patches = new Map();
  const payloads = join(bundle, 'payloads');
  if (!lstatSync(payloads, { throwIfNoEntry: false })?.isDirectory()) return patches;
  for (const [shard, wanted] of wantedByShard) {
    try {
      const file = join(payloads, `${String(shard).padStart(6, '0')}.zst`);
      const bytes = zstdDecompressSync(readBoundedFile(file, shardLimit), { maxOutputLength: shardLimit });
      // Each record in a v4 shard has a 16-bit ID length and a 64-bit JSON length.
      for (let offset = 0; offset + 10 <= bytes.length;) {
        const keySize = bytes.readUInt16LE(offset);
        const size = Number(bytes.readBigUInt64LE(offset + 2));
        const start = offset + 10 + keySize;
        const end = start + size;
        if (end > bytes.length) break;
        const id = bytes.toString('utf8', offset + 10, start);
        offset = end;
        if (!wanted.has(id) || size > patchLimit) continue;
        let record;
        try {
          record = JSON.parse(bytes.toString('utf8', start, end));
        } catch {
          continue;
        }
        if (record?.success !== true || record.status !== 'completed' || !isRecord(record.changes)) continue;
        const changes = Object.entries(record.changes);
        if (changes.some(([, change]) => !['add', 'delete', 'update'].includes(change?.type))) continue;
        const paths = changes.flatMap(([path, change]) => change.move_path == null ? [path] : [path, change.move_path]);
        if (paths.length && paths.every((path) => typeof path === 'string' && isAbsolute(path) && !path.includes('\0'))) {
          patches.set(id, { callId: record.call_id, turnId: record.turn_id, paths });
        }
      }
    } catch {
      // Tests from the reduced state remain usable when a patch payload is unreadable.
    }
  }
  return patches;
}

function accountedCell(call, cells, calls) {
  const cell = cells.get(call.started_code_cell_id);
  return cell?.code_cell_id === call.started_code_cell_id && cell.thread_id === call.thread_id &&
    cell.codex_turn_id === call.started_by_codex_turn_id && cell.execution?.status === 'completed' &&
    Array.isArray(cell.nested_tool_call_ids) && cell.nested_tool_call_ids.length > 0 &&
    cell.nested_tool_call_ids.every((id) => {
      const nested = calls.get(id);
      return nested?.tool_call_id === id && nested.thread_id === call.thread_id &&
        nested.started_by_codex_turn_id === cell.codex_turn_id &&
        nested.requester?.type === 'code_cell' && nested.requester.code_cell_id === cell.code_cell_id;
    });
}

function terminalAction(call, operations, callOrder, root, classification) {
  const terminal = operations.get(call.terminal_operation_id);
  const { request, result } = terminal ?? {};
  const order = executionOrder(terminal?.execution);
  if (terminal?.tool_call_id !== call.tool_call_id || terminal.operation_id !== call.terminal_operation_id ||
      terminal.kind !== 'exec_command' ||
      request?.type !== 'exec_command' || !order || typeof request.cwd !== 'string' ||
      order.order < callOrder.order || order.endOrder > callOrder.endOrder ||
      !isAbsolute(request.cwd) || !within(root, resolve(request.cwd))) return;
  const action = classifyCommand(terminalCommand(request.command), result?.exit_code, classification,
    [result?.stdout, result?.stderr].filter((part) => typeof part === 'string').join('\n'));
  return { ...action, ...order };
}

export function decodeRuntimeEvidence(state, bundle, { thread, scope, runId, root, classification }) {
  if (state?.schema_version !== 4 || state.root_thread_id !== thread || state.status !== 'completed' ||
      state.recording_status !== 'complete' || recordedTables.some((table) => !isRecord(state[table]))) return;
  const threads = new Map(Object.entries(state.threads));
  const rootThread = threads.get(thread);
  if (rootThread?.thread_id !== thread || rootThread.origin?.type !== 'root') return;
  const linked = linkedThreads(threads, thread);
  const calls = new Map(Object.entries(state.tool_calls));
  if (!calls.size) return;
  const turns = new Map(Object.entries(state.codex_turns));
  const cells = new Map(Object.entries(state.code_cells));
  const operations = new Map(Object.entries(state.terminal_operations));
  const patches = readPatchRecords(bundle, calls, new Map(Object.entries(state.raw_payloads)), linked);
  const events = [];
  for (const [id, call] of calls) {
    const order = executionOrder(call?.execution);
    const turn = turns.get(call?.started_by_codex_turn_id);
    let action;
    if (order && call.tool_call_id === id && linked.has(call.thread_id) &&
        turn?.thread_id === call.thread_id && turn.codex_turn_id === call.started_by_codex_turn_id) {
      if (call.kind?.type === 'apply_patch' && call.execution.status === 'completed' &&
          Array.isArray(call.raw_runtime_payload_ids)) {
        const patch = call.raw_runtime_payload_ids.map((payload) => patches.get(payload)).find((candidate) =>
          candidate?.callId === id && candidate.turnId === call.started_by_codex_turn_id);
        if (patch) {
          action = classifyEdits(patch.paths, root, classification);
          if (!action) continue;
        }
      } else if (call.kind?.type === 'exec_command') {
        action = terminalAction(call, operations, order, root, classification);
      } else if (call.kind?.type === 'other' && call.kind.name === 'exec' && call.started_code_cell_id &&
          accountedCell(call, cells, calls)) continue;
    }
    events.push(normalizedEvent({ ...scope, runId, source: 'codex-runtime', sessionId: thread,
      sourceId: id, ...order,
      ...(action ?? { kind: 'uncertain', summary: 'The action was not confirmed by the local Codex trace.' }),
    }));
  }
  return events;
}

export function collectRuntimeEvidence(capture, command, context, timeout) {
  try {
    const bundle = selectBundle(capture, context.thread);
    if (!bundle) return;
    const output = join(capture, 'state.json');
    if (lstatSync(output, { throwIfNoEntry: false })) return;
    const [executable, ...launcher] = command;
    const reduced = spawnSync(executable, [...launcher, 'debug', 'trace-reduce', '-o', output, bundle], {
      windowsHide: true, timeout, stdio: 'ignore',
    });
    if (reduced.status !== 0 || reduced.error) return;
    return decodeRuntimeEvidence(JSON.parse(readBoundedFile(output, stateLimit)), bundle, context);
  } catch {
    // Keep JSONL observations when the local trace cannot be read safely.
  }
}
