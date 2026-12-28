import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

function fixture(t) {
  const scratch = mkdtempSync(join(tmpdir(), 'heatmap project agents '));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const project = join(scratch, 'docs project');
  mkdirSync(project);
  writeFileSync(join(project, 'AGENTS.md'), 'Check setup instructions.\n');
  const env = { ...process.env, CODEX_HOME: join(scratch, 'codex profile'),
    PI_CODING_AGENT_DIR: join(scratch, 'pi profile') };
  const invoke = (args, input) => {
    const child = spawnSync(process.execPath, [cli, ...args], { cwd: project, env, input, encoding: 'utf8' });
    assert.ifError(child.error);
    return child;
  };
  const command = (args, input) => {
    const child = invoke(args, input);
    assert.equal(child.status, 0, child.stderr || child.stdout);
    return child.stdout;
  };
  const connect = (mode, ...agents) => command(['connect', '--project', project, '--mode', mode, ...agents]);
  const disconnect = () => command(['disconnect', '--project', project]);
  return { project, env, invoke, command, connect, disconnect };
}

test('project client registrations switch modes and preserve unrelated configuration on removal', (t) => {
  const { project, env, invoke, connect, disconnect } = fixture(t);
  const hookFile = join(project, '.codex', 'hooks.json');
  const skill = join(project, '.agents', 'skills', 'heatmap-report', 'SKILL.md');
  const skillPolicy = join(project, '.agents', 'skills', 'heatmap-report', 'agents', 'openai.yaml');
  const extension = join(project, '.pi', 'extensions', 'agent-rules-heatmap.ts');
  const unrelatedHook = { hooks: [{ type: 'command', command: 'node existing-hook.mjs' }] };
  const existingHooks = { hooks: { UserPromptSubmit: [unrelatedHook] } };
  const readHooks = () => JSON.parse(readFileSync(hookFile, 'utf8'));
  const existingFiles = [
    [hookFile, JSON.stringify(existingHooks)],
    [join(project, '.codex', 'config.toml'), 'approval_policy = "on-request"\n'],
    [join(project, '.pi', 'settings.json'), '{"theme":"dark"}\n'],
    [join(env.CODEX_HOME, 'config.toml'), 'approval_policy = "never"\n'],
    [join(env.PI_CODING_AGENT_DIR, 'settings.json'), '{"theme":"light"}\n'],
  ];
  for (const [file, contents] of existingFiles) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  }

  connect('manual');
  assert.match(readFileSync(skill, 'utf8'), /^---\r?\n[\s\S]*?^disable-model-invocation: true\r?\n[\s\S]*?^---\s*$/m);
  assert.match(readFileSync(skillPolicy, 'utf8'), /^\s*allow_implicit_invocation: false\s*$/m);
  assert.deepEqual(readHooks(), existingHooks);
  assert.equal(existsSync(extension), false);

  assert.notEqual(invoke(['connect', '--mode', 'auto']).status, 0,
    'switching from manual to auto requires a client selection');
  connect('auto', '--client', 'codex', '--client', 'pi');
  assert.ok(existsSync(extension), 'auto registers the selected Pi integration');
  const { hooks } = readHooks();
  assert.ok(hooks.UserPromptSubmit.some((entry) => JSON.stringify(entry) === JSON.stringify(unrelatedHook)));
  for (const event of ['UserPromptSubmit', 'Stop', 'Interrupt']) {
    assert.ok(hooks[event]?.some((entry) => entry.hooks.some(({ command }) =>
      /\bproject-hook --client codex\b/.test(command))),
      `auto registers the Codex ${event} hook`);
  }
  assert.equal(existsSync(join(project, '.mcp.json')), false);

  connect('auto');
  assert.ok(existsSync(extension), 'reconnecting active auto retains Pi');
  assert.ok(readHooks().hooks.Stop, 'reconnecting active auto retains Codex');

  connect('manual');
  assert.deepEqual(readHooks(), existingHooks);
  assert.equal(existsSync(extension), false);
  assert.ok(existsSync(skill));
  assert.notEqual(invoke(['connect', '--mode', 'auto']).status, 0,
    'switching to manual clears the client selection');
  connect('auto', '--client', 'codex', '--client', 'pi');
  disconnect();
  assert.deepEqual(readHooks(), existingHooks);
  for (const path of [skill, skillPolicy, extension]) assert.equal(existsSync(path), false);
  for (const [file, contents] of existingFiles.slice(1)) assert.equal(readFileSync(file, 'utf8'), contents);
  connect('manual');
  assert.deepEqual(readHooks(), existingHooks);
  assert.equal(existsSync(extension), false);
  assert.ok(existsSync(skill), 'manual reinstalls the shared skill after disconnecting');
});

test('connect accepts client selection only in auto mode', (t) => {
  const { invoke } = fixture(t);
  assert.notEqual(invoke(['connect', '--mode', 'auto']).status, 0,
    'a fresh automatic connection requires a client');
  assert.notEqual(invoke(['connect', '--mode', 'auto', '--agent', 'codex']).status, 0,
    'the former selector has been removed');
  const manual = invoke(['connect', '--mode', 'manual', '--client', 'codex']);
  assert.notEqual(manual.status, 0);
  assert.match(manual.stderr, /--client.*auto/i);
});

test('manual CLI reporting preserves an existing project-owned skill and policy', (t) => {
  const { project, connect, command, disconnect } = fixture(t);
  const skill = join(project, '.agents', 'skills', 'heatmap-report', 'SKILL.md');
  const policy = join(dirname(skill), 'agents', 'openai.yaml');
  const original = 'Check the project-specific examples before publishing.\n';
  mkdirSync(dirname(skill), { recursive: true });
  writeFileSync(skill, original);

  connect('manual');
  const { reportToken } = JSON.parse(command(['usage', 'start']));
  const { sections } = JSON.parse(command(['usage', 'sections', '--token', reportToken]));
  assert.ok(sections.some(({ text }) => text === original.trim()));
  assert.equal(readFileSync(skill, 'utf8'), original);
  assert.equal(existsSync(policy), false, 'manual mode must not add policy to a project-owned skill');
  disconnect();
  assert.equal(readFileSync(skill, 'utf8'), original);
  assert.equal(existsSync(policy), false);
});

test('the Codex project hook reuses its turn token and seals CLI evidence on interruption', (t) => {
  const { project, invoke, command, connect, disconnect } = fixture(t);
  const hook = (hookEvent, turnId = 'docs-turn', fields = {}) => JSON.parse(command(
    ['project-hook', '--project', project, '--client', 'codex'],
    JSON.stringify({ hook_event_name: hookEvent, cwd: project, session_id: 'docs-session', turn_id: turnId, ...fields }),
  ));
  assert.deepEqual(hook('UserPromptSubmit', 'before-connect'), {});
  connect('auto', '--client', 'codex');
  const context = (reply) => {
    assert.equal(reply.hookSpecificOutput?.hookEventName, 'UserPromptSubmit');
    return reply.hookSpecificOutput.additionalContext;
  };
  const instructions = context(hook('UserPromptSubmit'));
  assert.match(instructions, /\busage sections\b/);
  const reportToken = /(?:reportToken:\s*|--token\s+)([a-f0-9]{32})\b/.exec(instructions)?.[1];
  assert.ok(reportToken, 'the hook gives the agent a token to use with the CLI');
  assert.ok(context(hook('UserPromptSubmit')).includes(reportToken), 'a retry retains the turn token');

  const { sections } = JSON.parse(command(['usage', 'sections', '--token', reportToken]));
  const section = sections.find(({ path }) => path === 'AGENTS.md');
  assert.ok(section);
  const add = ['usage', 'add', '--token', reportToken, '--action', 'Checked setup instructions',
    '--artifact', 'notes/setup.md', '--ref', `${section.path}#${section.id}`];
  command(add);
  assert.deepEqual(hook('Interrupt'), {});
  assert.notEqual(invoke(['usage', 'close', '--token', reportToken]).status, 0);

  const next = /--token\s+([a-f0-9]{32})\b/.exec(context(hook('UserPromptSubmit', 'stop-turn')))?.[1];
  assert.ok(next && next !== reportToken);
  command(add.map((part) => part === reportToken ? next : part));
  const reminder = hook('Stop', 'stop-turn');
  assert.equal(reminder.decision, 'block');
  assert.ok(reminder.reason.includes(next));
  assert.deepEqual(hook('Stop', 'stop-turn', { stop_hook_active: true }), {});
  assert.notEqual(invoke(['usage', 'close', '--token', next]).status, 0);

  const out = join(project, 'report.html');
  command(['report', '--project', project, '--out', out]);
  const html = readFileSync(out, 'utf8');
  const snapshot = /<script type="application\/json" id="snapshot">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(snapshot);
  const { runs } = JSON.parse(snapshot[1]);
  assert.equal(runs.filter(({ selfReports }) => selfReports?.some(({ status, entryCount }) =>
    status === 'incomplete' && entryCount === 1)).length, 2);
  disconnect();
  assert.deepEqual(hook('UserPromptSubmit', 'later-turn'), {});
});

test('project registration changes wait for the connection write lock', async (t) => {
  const { project, connect, env } = fixture(t);
  connect('manual');
  const hooks = join(project, '.codex', 'hooks.json');
  const database = new DatabaseSync(join(project, '.agent-rules-heatmap', 'events.sqlite'));
  database.exec('BEGIN IMMEDIATE');
  const child = spawn(process.execPath, [cli, 'connect', '--mode', 'auto', '--client', 'codex'], {
    cwd: project, env, stdio: 'ignore',
  });
  const exited = once(child, 'close');
  let exposed;
  try {
    await once(child, 'spawn');
    await wait(600);
    exposed = existsSync(hooks);
  } finally {
    database.exec('ROLLBACK');
    database.close();
  }
  const [code] = await exited;
  assert.equal(code, 0);
  assert.equal(exposed, false, 'another writer still owned the connection while these hooks were installed');
  assert.ok(existsSync(hooks));
});

test('Pi receives reporting commands for its Bash tool on every platform', async (t) => {
  const { project, connect } = fixture(t);
  connect('auto', '--client', 'pi');
  const extension = pathToFileURL(join(project, '.pi', 'extensions', 'agent-rules-heatmap.ts'));
  const { default: register } = await import(extension.href);
  const handlers = new Map();
  register({ on: (event, handler) => handlers.set(event, handler) });
  const { message } = handlers.get('before_agent_start')({ messageType: 'user' }, {
    cwd: project, sessionManager: { getSessionId: () => 'pi-session' },
  });
  const command = /List exact section references with: (.+)/.exec(message.content)?.[1];
  assert.match(command, /^'.+?' '.+?' usage sections --project '.+?' --token [a-f0-9]{32}$/);
  if (process.platform === 'win32') assert.doesNotMatch(command, /[A-Za-z]:\\/);
  handlers.get('agent_settled')();
});
