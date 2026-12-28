import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { digest, loadCatalog, within } from './catalog.mjs';
import { classifyCommand, classifyEdits, normalizedEvent } from './events.mjs';
import { finishSelfReport, hasSelfReportContext, interruptSelfReport, startSelfReport } from './self-report.mjs';
import { openStore } from './store.mjs';

const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));
const bodyLimit = 1024 * 1024;
const skillLog = 'codex.skill_invocation';
const logAttributeKeys = new Set(['event.name', 'conversation.id', 'turn.id', 'skill.name', 'skill.invocation_type']);
const identifier = (value) => typeof value === 'string' && /^[A-Za-z0-9_.:@-]{1,128}$/.test(value) ? value : undefined;

export async function collectBody(stream) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > bodyLimit) {
      stream.resume();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function hookConfig(project, catalog, db, selfReport = false) {
  const args = [process.execPath, cli, 'hook', '--project', realpathSync(project),
    '--catalog', resolve(catalog), '--db', resolve(db), ...(selfReport ? ['--self-report'] : [])];
  const command = args.map((arg) => "'" + arg.replaceAll("'", "'\\''") + "'").join(' ').replace("'hook'", 'hook');
  const script = '& ' + args.map((arg) => "'" + arg.replaceAll("'", "''") + "'").join(' ');
  const commandWindows = 'powershell.exe -NoProfile -NonInteractive -EncodedCommand ' +
    Buffer.from(script, 'utf16le').toString('base64');
  const handler = { type: 'command', command, commandWindows, timeout: 15 };
  return {
    hooks: {
      PostToolUse: [{ matcher: '^(Bash|apply_patch|Edit|Write)$', hooks: [{ ...handler, async: true }] }],
      Stop: [{ hooks: [handler] }],
      ...(selfReport ? {
        UserPromptSubmit: [{ hooks: [handler] }],
        SubagentStart: [{ hooks: [handler] }],
        SubagentStop: [{ hooks: [handler] }],
        Interrupt: [{ hooks: [{ ...handler, timeout: 3 }] }],
      } : {}),
    },
  };
}

function commandResult(response) {
  if (typeof response === 'string') {
    const chunks = response.match(/^(?:Chunk ID: [^\r\n]+\r?\n)?(?:Wall time: [^\r\n]+\r?\n)?(?:Process exited with code |Exit code: )(-?\d+)\r?\n?/);
    return { exitCode: chunks ? Number(chunks[1]) : null, output: chunks ? response.slice(chunks[0].length) : '' };
  }
  return { exitCode: response?.exit_code, output: response?.output };
}

function postToolAction(payload, cwd, project, classification) {
  const { tool_name: tool, tool_input: input, tool_response: response } = payload;
  if (tool === 'Bash') {
    const { exitCode, output } = commandResult(response);
    return classifyCommand(input?.command, exitCode, classification, output);
  }
  if (tool === 'apply_patch') {
    const patch = typeof input?.command === 'string' ? input.command : '';
    const paths = [...patch.matchAll(/^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$/gm)]
      .map(([, path]) => resolve(cwd, path.trim()));
    if ((typeof response === 'string' && /^Success\. Updated the following files:/i.test(response.trimStart())) ||
        response?.success === true || response?.exit_code === 0) {
      return classifyEdits(paths, project, classification);
    }
    return { kind: 'uncertain', summary: 'The edit did not have a confirmed outcome.' };
  }
}

export function recordHook(payload, { project, catalog: catalogPath, db, 'self-report': selfReport }) {
  const name = payload?.hook_event_name;
  const sessionId = identifier(payload?.session_id);
  const turnId = identifier(payload?.turn_id);
  const startsReport = selfReport && ['UserPromptSubmit', 'SubagentStart'].includes(name);
  const childStops = selfReport && name === 'SubagentStop';
  const interruptsReport = selfReport && name === 'Interrupt';
  if (!sessionId || !turnId || !(startsReport || childStops || interruptsReport || ['Stop', 'PostToolUse'].includes(name))) return;
  if (typeof payload.cwd !== 'string') return;
  const startedBySubagent = payload.agent_id !== undefined || payload.agent_type !== undefined;
  const actor = name === 'SubagentStart' || childStops ? identifier(payload.agent_id) : null;
  if (actor === undefined || ((name === 'UserPromptSubmit' || interruptsReport) && startedBySubagent)) return;
  if (name === 'PostToolUse' && !startedBySubagent && !['Bash', 'apply_patch'].includes(payload.tool_name)) return;
  const catalog = loadCatalog(catalogPath);
  const root = realpathSync(project ?? catalog.root ?? dirname(resolve(catalogPath)));
  if (catalog.root && realpathSync(catalog.root) !== root) return;
  const cwd = realpathSync(payload.cwd);
  if (!within(root, cwd)) return;
  const scope = { mode: 'project', project: catalog.project };
  const runId = digest(JSON.stringify([scope, root, sessionId, turnId]));
  const rootStops = name === 'Stop' && !startedBySubagent;
  const store = openStore(db);
  try {
    if (interruptsReport) return interruptSelfReport(store, runId);
    const completesRun = rootStops || (childStops && hasSelfReportContext(store, runId, actor) &&
      !hasSelfReportContext(store, runId, null));
    const run = { id: runId, ...scope, sessionId, turnId,
      status: completesRun ? 'completed' : undefined,
      model: identifier(payload.model), globalInstructions: 'unknown', usage: null,
    };
    if (startsReport) return startSelfReport(store, run, scope, { ...catalog, root }, actor, name);
    if (selfReport && (rootStops || childStops)) {
      const continuation = finishSelfReport(store, runId, actor, payload.stop_hook_active === true);
      if (continuation || !completesRun) return continuation;
    }
    store.write({
      run,
      observation: {
        catalog: { ...catalog, root }, scope,
        normalize(classification) {
          // Neither completion order nor the arrival of background hooks establishes tool order.
          const action = completesRun
            ? { kind: 'stop', summary: 'Codex reported that the turn ended.' }
            : startedBySubagent
              ? { kind: 'uncertain', summary: 'The subagent action could not be linked to its parent run.' }
              : postToolAction(payload, cwd, root, classification);
          if (!action) return;
          const sourceId = completesRun ? 'stop' : identifier(payload.tool_use_id) ?? [action.kind, action.test];
          return normalizedEvent({
            ...scope, runId, source: 'hook', sourceId, sessionId, turnId,
            receivedAt: new Date().toISOString(), ...action,
          });
        },
      },
    });
  } finally {
    store.close();
  }
}

function attributes(record) {
  return Object.fromEntries((Array.isArray(record?.attributes) ? record.attributes : [])
    .filter((attribute) => logAttributeKeys.has(attribute?.key) && typeof attribute?.value?.stringValue === 'string')
    .map(({ key, value }) => [key, value.stringValue]));
}

function nanoseconds(value) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return undefined;
  const number = String(value);
  return /^\d{1,20}$/.test(number) ? number : undefined;
}

function parseSkillEvents(packet) {
  if (!Array.isArray(packet?.resourceLogs)) throw new TypeError('resourceLogs');
  const events = [];
  for (const resource of packet.resourceLogs) {
    if (!Array.isArray(resource?.scopeLogs)) continue;
    for (const scope of resource.scopeLogs) {
      if (!Array.isArray(scope?.logRecords)) continue;
      for (const record of scope.logRecords) {
        const fields = attributes(record);
        const name = record?.eventName || fields['event.name'] || record?.body?.stringValue;
        if (name !== skillLog) continue;
        const sessionId = identifier(fields['conversation.id']);
        const turnId = identifier(fields['turn.id']);
        const skill = fields['skill.name'];
        const invocation = fields['skill.invocation_type'];
        if (!sessionId || !['explicit', 'implicit'].includes(invocation) ||
            typeof skill !== 'string' || !/^[\p{L}\p{N}_.:@/ -]{1,128}$/u.test(skill)) continue;
        const timeUnixNano = nanoseconds(record.timeUnixNano) ?? nanoseconds(record.observedTimeUnixNano);
        const time = timeUnixNano ? new Date(Number(BigInt(timeUnixNano) / 1000000n)).toISOString() : undefined;
        events.push(normalizedEvent({
          runId: null, mode: null, project: null, sessionId, turnId, source: 'otlp',
          sourceId: [skill, invocation, timeUnixNano], time, kind: 'skill',
          skill, invocation, summary: 'A skill activation was observed.',
        }));
      }
    }
  }
  return events;
}

export async function runOtlp(db, port) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('The OTLP port must be an integer from 0 to 65535.');
  const store = openStore(db);
  const server = createServer(async (request, response) => {
    if (request.url !== '/v1/logs') {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== 'POST') {
      response.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    const encoding = request.headers['content-encoding'];
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '') || (encoding && encoding !== 'gzip')) {
      response.writeHead(415).end();
      return;
    }
    let events;
    try {
      let raw = await collectBody(request);
      if (!raw) {
        response.writeHead(413).end();
        return;
      }
      if (encoding === 'gzip') raw = gunzipSync(raw, { maxOutputLength: bodyLimit });
      events = parseSkillEvents(JSON.parse(raw.toString('utf8')));
    } catch (error) {
      response.writeHead(error.code === 'ERR_BUFFER_TOO_LARGE' ? 413 : 400).end();
      return;
    }
    try {
      if (events.length) store.write({ events });
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    } catch (error) {
      console.error(`OTLP could not store events (${error.code ?? 'database error'}).`);
      response.writeHead(503).end();
    }
  });
  try {
    await new Promise((onListening, onError) => {
      server.once('error', onError);
      server.listen(port, '127.0.0.1', onListening);
    });
  } catch (error) {
    store.close();
    throw error;
  }
  console.error(`OTLP http://127.0.0.1:${server.address().port}/v1/logs`);
  const stop = () => server.close();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  server.once('close', () => {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    store.close();
  });
}
