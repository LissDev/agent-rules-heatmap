import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { draftCatalog } from './catalog.mjs';
import { abortSelfReport, createSelfReportContext, readSelfReportContext, recordRuleUsage } from './self-report.mjs';
import { openStore } from './store.mjs';

const stateDirectory = '.agent-rules-heatmap';

export function projectDatabase(root) {
  return join(root, stateDirectory, 'events.sqlite');
}

function directory(path) {
  const physical = realpathSync(path);
  if (!statSync(physical).isDirectory()) throw new Error('Specify the project directory.');
  return physical;
}

export function resolveProject(project, cwd = process.cwd()) {
  const start = directory(project === undefined ? cwd : resolve(cwd, project));
  if (project !== undefined) return start;
  for (let root = start; ; root = dirname(root)) {
    if (existsSync(projectDatabase(root)) || existsSync(join(root, '.git'))) return root;
    if (dirname(root) === root) return start;
  }
}

function localState(root, create = false) {
  const db = projectDatabase(root);
  const state = dirname(db);
  if (create) mkdirSync(state, { recursive: true, mode: 0o700 });
  if (realpathSync(state) !== state) throw new Error('The data directory must be inside the project.');
  for (const path of [db, `${db}-wal`, `${db}-shm`]) {
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (file && (!file.isFile() || file.nlink !== 1)) {
      throw new Error('The data directory must use regular files inside the project.');
    }
  }
  return db;
}

export function openProject(root, { readOnly = true } = {}) {
  root = directory(root);
  if (!existsSync(projectDatabase(root))) throw new Error('The project is not connected yet.');
  const store = openStore(localState(root), { readOnly });
  const settings = store.projectSettings();
  if (settings?.root !== root) {
    store.close();
    throw new Error('The database belongs to another project.');
  }
  return store;
}

export function projectStatus(root) {
  if (!existsSync(projectDatabase(root))) return { root, enabled: false };
  const store = openProject(root);
  try {
    return store.projectSettings();
  } finally {
    store.close();
  }
}

export function activeProject(root, { mode, generation } = {}) {
  const settings = projectStatus(root);
  if (settings.enabled && (mode === undefined || settings.mode === mode) &&
      (generation === undefined || settings.generation === generation)) return settings;
}

export function configureProject(root, { mode, files, plan }) {
  const connecting = mode !== undefined;
  root = directory(root);
  if (!connecting && !existsSync(projectDatabase(root))) throw new Error('The project is not connected yet.');
  const db = localState(root, connecting);
  if (connecting) {
    try {
      writeFileSync(join(dirname(db), '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const store = openStore(db);
  try {
    return store.configureProject(root, (previous) => {
      if (!connecting && !previous) throw new Error('The project is not connected yet.');
      const generation = connecting ? randomUUID() : undefined;
      const { applyFiles, agents, registrations, excludeDefaults } = plan(root, previous, generation);
      if (!connecting) return { applyFiles };
      const selected = files === undefined
        ? previous?.files ?? []
        : [...new Set(files.map((file) => realpathSync(resolve(root, file))))];
      const catalog = draftCatalog(root, selected, { includeDefaults: true, allowExternal: true, excludeDefaults });
      return { applyFiles, attachment: { mode, files: selected, catalog, generation, agents, registrations } };
    });
  } finally {
    store.close();
  }
}

export function beginProjectUsage(store, {
  client = 'cli', runId = randomUUID(), actor = null, sessionId, turnId, model, connection = store.projectSettings(),
} = {}) {
  if (!connection?.enabled) throw new Error('The project is disconnected.');
  const existing = readSelfReportContext(store, runId, actor);
  if (existing && existing.connection?.generation === connection.generation) return { reportToken: existing.reportToken };
  const { scope } = store.catalog(connection.catalogId);
  const catalog = draftCatalog(connection.root, connection.files, {
    includeDefaults: true,
    allowExternal: true,
    excludeDefaults: Object.keys(connection.registrations?.files ?? {}).map((file) => join(connection.root, file)),
  });
  const run = { id: runId, ...scope, client, sessionId, turnId, model, globalInstructions: 'unknown', usage: null };
  const context = createSelfReportContext(store, run, scope, catalog, actor, connection);
  if (!context) throw new Error('The project connection changed.');
  return { reportToken: context.reportToken };
}

export function listProjectSections(store, reportToken) {
  const context = store.reportContext(reportToken);
  if (!context) throw new Error('Unknown self-report token.');
  const sections = context.catalog.documents.flatMap(({ path, text, sections }) => {
    const lines = text.split('\n');
    return sections.map(({ id, revision, start, end }) => ({ path, id, revision, start, end,
      text: lines.slice(start - 1, end).join('\n') }));
  });
  return { sections };
}

function requireRecorded(result) {
  if (result.error) throw new Error(result.error);
  return result;
}

export function appendProjectUsage(store, reportToken, { action, artifact, refs }) {
  const { sections } = listProjectSections(store, reportToken);
  if (!Array.isArray(refs) || refs.length < 1 || refs.length > 8) throw new Error('Specify between 1 and 8 --ref values.');
  if (![action, artifact].every((value) => typeof value === 'string' && /\S/.test(value) && value.length <= 512)) {
    throw new Error('Specify --action and --artifact, each at most 512 characters.');
  }
  const pinned = new Map(sections.map(({ path, id, revision }) => [`${path}#${id}`, { path, id, revision }]));
  const references = [...new Set(refs)].map((ref) => {
    const reference = pinned.get(ref);
    if (!reference) throw new Error('The section is not in this turn’s catalog.');
    return reference;
  });
  return requireRecorded(recordRuleUsage(store, { reportToken, entries: [{ action, artifact, references }], finalize: false }));
}

export function closeProjectUsage(store, reportToken) {
  return requireRecorded(recordRuleUsage(store, { reportToken, entries: [], finalize: true }));
}

export function abortProjectUsage(store, reportToken) {
  return requireRecorded(abortSelfReport(store, reportToken));
}
