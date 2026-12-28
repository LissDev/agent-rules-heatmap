import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest } from './catalog.mjs';
import {
  activeProject, beginProjectUsage, configureProject, openProject, projectDatabase, resolveProject,
} from './project.mjs';
import { abortSelfReport, readSelfReport, readSelfReportContext } from './self-report.mjs';

const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));
const codexEvents = ['UserPromptSubmit', 'SubagentStart', 'Stop', 'SubagentStop', 'Interrupt'];
const skillPath = '.agents/skills/heatmap-report/SKILL.md';
const skillPolicyPath = '.agents/skills/heatmap-report/agents/openai.yaml';
const piPath = '.pi/extensions/agent-rules-heatmap.ts';
const codexHooksPath = '.codex/hooks.json';
const posixQuote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const powershellQuote = (value) => "'" + value.replaceAll("'", "''") + "'";

function commandPrefix(quote) {
  return `${quote(process.execPath)} ${quote(cli)}`;
}

function projectUsageCommand(root, powershell = process.platform === 'win32') {
  const quote = powershell ? powershellQuote
    : (value) => posixQuote(process.platform === 'win32' ? value.replaceAll('\\', '/') : value);
  return { command: `${powershell ? '& ' : ''}${commandPrefix(quote)} usage`, project: `--project ${quote(root)}` };
}

function usageInstructions(root, token, powershell) {
  const { command, project } = projectUsageCommand(root, powershell);
  const args = `${project} --token ${token}`;
  return [
    'Record the rules and skills that informed concrete actions in this turn.',
    `List exact section references with: ${command} sections ${args}`,
    `After each substantial action, save it with: ${command} add ${args} --action <description> --artifact <path> --ref <path#id>`,
    'Quote descriptions and references. Repeat --ref when multiple sections informed the action.',
    `Before finishing, run: ${command} close ${args}`,
  ].join('\n');
}

function skillText(root) {
  function instructions(powershell) {
    const { command, project } = projectUsageCommand(root, powershell);
    return `Run \`${command} start ${project}\` and use the returned reportToken locally.
Run \`${command} sections ${project} --token <token>\` to find the available section references.
After each substantial action, run \`${command} add ${project} --token <token> --action <description> --artifact <path> --ref <path#id>\`.
Before returning, run \`${command} close ${project} --token <token>\`, even when there were no entries.`;
  }
  const shellCommands = process.platform === 'win32'
    ? `## PowerShell\n\n${instructions(true)}\n\n## Bash\n\n${instructions(false)}` : instructions(false);
  return `---
name: heatmap-report
description: Record the exact rule and skill sections that informed work in this project.
disable-model-invocation: true
---

# Record rule usage

When the user invokes this skill, start a report if the turn did not supply a token.
Quote descriptions and references, and repeat \`--ref\` when needed.

${shellCommands}
`;
}

function codexHandler(root, generation, event) {
  const shellArgs = (quote) =>
    `project-hook --client codex --project ${quote(root)} --generation ${quote(generation)}`;
  const script = `& ${commandPrefix(powershellQuote)} ${shellArgs(powershellQuote)}`;
  return {
    type: 'command',
    command: `${commandPrefix(posixQuote)} ${shellArgs(posixQuote)}`,
    commandWindows: 'powershell.exe -NoProfile -NonInteractive -EncodedCommand ' +
      Buffer.from(script, 'utf16le').toString('base64'),
    timeout: event === 'Interrupt' ? 3 : 15,
  };
}

function piExtension(root, generation) {
  return `import { registerPiReporter } from ${JSON.stringify(import.meta.url)};

export default function(pi: Parameters<typeof registerPiReporter>[0]) {
  registerPiReporter(pi, ${JSON.stringify(root)}, ${JSON.stringify(generation)});
}
`;
}

function readLocal(root, name) {
  const pieces = name.split('/');
  let path = root;
  for (const [index, piece] of pieces.entries()) {
    path = join(path, piece);
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry) return;
    const valid = index === pieces.length - 1 ? entry.isFile() && entry.nlink === 1 : entry.isDirectory();
    if (!valid) throw new TypeError(`Expected an ordinary project path for ${name}.`);
  }
  return readFileSync(path, 'utf8');
}

function replaceLocal(root, name, before, after) {
  if (readLocal(root, name) !== before) throw new Error(`Project file changed while updating ${name}.`);
  const path = join(root, name);
  if (after === undefined) {
    unlinkSync(path);
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${randomUUID()}.tmp`);
  const mode = lstatSync(path, { throwIfNoEntry: false })?.mode ?? 0o600;
  try {
    writeFileSync(tmp, after, { flag: 'wx', mode });
    renameSync(tmp, path);
  } finally {
    const remaining = lstatSync(tmp, { throwIfNoEntry: false });
    if (remaining) unlinkSync(tmp);
  }
}

function applyProjectFiles(root, changes) {
  const applied = [];
  function undo() {
    for (const { name, before, after } of applied.reverse()) {
      try {
        replaceLocal(root, name, after, before);
      } catch {
        console.error(`Could not restore ${name} after the project update failed.`);
      }
    }
  }
  try {
    for (const change of changes) {
      replaceLocal(root, change.name, change.before, change.after);
      applied.push(change);
    }
  } catch (error) {
    undo();
    throw error;
  }
  return undo;
}

function updateHooks(root, generation, enabled, owned = {}) {
  const before = readLocal(root, codexHooksPath);
  const config = before === undefined ? { hooks: {} } : JSON.parse(before.replace(/^\uFEFF/, ''));
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      (config.hooks !== undefined && (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)))) {
    throw new TypeError('Expected a Codex hook configuration object.');
  }
  const hooks = { ...config.hooks };
  const registrations = {};
  for (const event of codexEvents) {
    const groups = hooks[event] ?? [];
    if (!owned[event] && !enabled) continue;
    if (!Array.isArray(groups)) throw new TypeError(`Expected an array of Codex ${event} hook groups.`);
    const retained = groups.flatMap((group) => {
      if (!owned[event] || !Array.isArray(group?.hooks)) return [group];
      const handlers = group.hooks.filter((handler) => digest(JSON.stringify(handler)) !== owned[event]);
      if (handlers.length === group.hooks.length) return [group];
      return handlers.length || Object.keys(group).length > 1 ? [{ ...group, hooks: handlers }] : [];
    });
    if (enabled) {
      const handler = codexHandler(root, generation, event);
      retained.push({ hooks: [handler] });
      registrations[event] = digest(JSON.stringify(handler));
    }
    if (retained.length) hooks[event] = retained;
    else delete hooks[event];
  }
  const unchanged = JSON.stringify(hooks) === JSON.stringify(config.hooks);
  const after = unchanged ? before : JSON.stringify({ ...config, hooks }, null, 2) + '\n';
  return { before, after, registrations };
}

function planRegistrations(root, { mode, agents, generation }, owned = {}) {
  const installSkill = mode !== undefined;
  const changes = [];
  const registrations = { files: {}, hooks: {} };
  const manualSkillFiles = new Map();
  let preserveSkill = false;
  if (mode === 'manual') {
    for (const name of [skillPath, skillPolicyPath]) {
      let before;
      try {
        before = readLocal(root, name);
        if (before !== undefined && digest(before) !== owned.files?.[name]) preserveSkill = true;
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        preserveSkill = true;
      }
      manualSkillFiles.set(name, before);
    }
    if (preserveSkill) console.error('Existing heatmap-report skill or policy is in use. Start manual reports through the CLI.');
  }
  const files = {
    [skillPath]: installSkill ? skillText(root) : undefined,
    [skillPolicyPath]: installSkill ? 'policy:\n  allow_implicit_invocation: false\n' : undefined,
    [piPath]: agents.includes('pi') ? piExtension(root, generation) : undefined,
  };
  for (const [name, desired] of Object.entries(files)) {
    const ownedHash = owned.files?.[name];
    if (desired === undefined && ownedHash === undefined) continue;
    let before;
    try {
      before = manualSkillFiles.has(name) ? manualSkillFiles.get(name) : readLocal(root, name);
    } catch (error) {
      if (desired !== undefined || !(error instanceof TypeError)) throw error;
      registrations.files[name] = ownedHash;
      console.error(`Left ${name} in place because it is no longer an ordinary project file.`);
      continue;
    }
    if (preserveSkill && manualSkillFiles.has(name)) {
      if (before !== undefined && digest(before) === ownedHash) registrations.files[name] = ownedHash;
      continue;
    }
    if (before !== undefined && digest(before) !== ownedHash) {
      if (desired !== undefined) throw new Error(`Project file is already in use: ${name}.`);
      continue;
    }
    if (desired !== undefined) registrations.files[name] = digest(desired);
    if (before !== desired) changes.push({ name, before, after: desired });
  }
  const enableCodex = agents.includes('codex');
  if (enableCodex || Object.keys(owned.hooks ?? {}).length) {
    try {
      const { before, after, registrations: hooks } = updateHooks(root, generation, enableCodex, owned.hooks);
      registrations.hooks = hooks;
      if (before !== after) changes.push({ name: codexHooksPath, before, after });
    } catch (error) {
      if (enableCodex || !(error instanceof TypeError || error instanceof SyntaxError)) throw error;
      registrations.hooks = owned.hooks;
      console.error(`Left ${codexHooksPath} in place because its configuration could not be safely updated.`);
    }
  }
  return { agents, registrations, excludeDefaults: registrations.files[skillPath] ? [join(root, skillPath)] : [],
    applyFiles: () => applyProjectFiles(root, changes) };
}

export function connectProjectAgents(root, { mode, files, clients }) {
  if (!['manual', 'auto'].includes(mode)) throw new Error('Specify --mode manual or --mode auto.');
  const automatic = mode === 'auto';
  if (!automatic && clients !== undefined) throw new Error('--client is only available in auto mode.');
  const selectClient = 'Specify --client codex or --client pi.';
  if (clients?.some((client) => !['codex', 'pi'].includes(client)) ||
      (automatic && !clients?.length && !existsSync(projectDatabase(root)))) throw new Error(selectClient);
  return configureProject(root, { mode, files, plan(project, previous, generation) {
    const activeClients = previous?.enabled && previous.mode === 'auto' ? previous.agents : [];
    const agents = automatic ? [...new Set(clients ?? activeClients)] : [];
    if (automatic && agents.length === 0) throw new Error(selectClient);
    return planRegistrations(project, { mode, agents, generation }, previous?.registrations);
  } });
}

export function disconnectProjectAgents(root) {
  return configureProject(root, { plan: (project, previous) => planRegistrations(project, { agents: [] }, previous.registrations) });
}

function matchingProject(root, cwd, client, generation) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return;
  const workingProject = resolveProject(undefined, cwd);
  if (relative(root, workingProject) !== '') return;
  const settings = activeProject(root, { mode: 'auto', generation });
  if (settings?.agents?.includes(client)) return settings;
}

const identifier = (value) => typeof value === 'string' && /^[A-Za-z0-9_.:@-]{1,128}$/.test(value) ? value : undefined;

export function recordProjectHook(payload, { root, client, generation }) {
  const event = payload?.hook_event_name;
  const sessionId = identifier(payload?.session_id);
  const turnId = identifier(payload?.turn_id);
  if (client !== 'codex' || !sessionId || !turnId || !codexEvents.includes(event)) return;
  const subagent = event === 'SubagentStart' || event === 'SubagentStop';
  const actor = subagent ? identifier(payload.agent_id) : null;
  if (actor === undefined || (!subagent && payload.agent_id !== undefined)) return;
  const connection = matchingProject(root, payload.cwd, client, generation);
  if (!connection) return;
  const runId = digest(JSON.stringify([client, connection.generation, sessionId, turnId]));
  const store = openProject(root, { readOnly: false });
  try {
    if (event === 'UserPromptSubmit' || event === 'SubagentStart') {
      const { reportToken } = beginProjectUsage(store, {
        client, sessionId, turnId, runId, actor, connection, model: identifier(payload.model),
      });
      return { hookSpecificOutput: { hookEventName: event, additionalContext: usageInstructions(root, reportToken) } };
    }
    const context = readSelfReportContext(store, runId, actor);
    if (!context) return;
    const report = readSelfReport(store, runId, actor);
    if (report && report.status !== 'draft') return;
    if (event === 'Interrupt' || payload.stop_hook_active === true) {
      abortSelfReport(store, context.reportToken);
      return;
    }
    return { decision: 'block', reason: usageInstructions(root, context.reportToken) };
  } finally {
    store.close();
  }
}

export function registerPiReporter(pi, root, generation) {
  let token;
  const finish = () => {
    const reportToken = token;
    token = undefined;
    if (!reportToken) return;
    const store = openProject(root, { readOnly: false });
    try {
      abortSelfReport(store, reportToken);
    } finally {
      store.close();
    }
  };
  pi.on('before_agent_start', (event, ctx) => {
    if (event.messageType !== 'user') return;
    finish();
    const connection = matchingProject(root, ctx.cwd, 'pi', generation);
    if (!connection) return;
    const store = openProject(root, { readOnly: false });
    try {
      const { reportToken } = beginProjectUsage(store, {
        client: 'pi', connection, sessionId: ctx.sessionManager.getSessionId(),
      });
      token = reportToken;
      return { message: { customType: 'agent-rules-heatmap', content: usageInstructions(root, token, false), display: false } };
    } finally {
      store.close();
    }
  });
  pi.on('agent_settled', finish);
  pi.on('session_shutdown', finish);
}
