import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { digest, loadCatalog, within } from './catalog.mjs';
import { normalizedEvent } from './events.mjs';
import { collectRuntimeEvidence } from './runtime-trace.mjs';
import { decodeTrace } from './trace.mjs';

export const demoSuite = fileURLToPath(new URL('../demo/suite.json', import.meta.url));

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
}

function childPath(root, path) {
  if (typeof path !== 'string' || !path) throw new Error('The suite is missing a file or fixture path.');
  const selected = resolve(root, path);
  if (!within(root, selected)) throw new Error('Suite files and artifacts must be inside the selected directory.');
  const actual = realpathSync(selected);
  if (!within(root, actual)) throw new Error('A suite symlink points outside the selected directory.');
  return actual;
}

function entriesWithIds(entries, label) {
  if (!Array.isArray(entries) || !entries.length || entries.some((entry) => typeof entry?.id !== 'string' || !entry.id) ||
      new Set(entries.map(({ id }) => id)).size !== entries.length) {
    throw new Error(`Provide a non-empty list of ${label} with unique IDs.`);
  }
  return entries;
}

function artifactCheck(directory, check) {
  if (!directory || !check) return { status: 'unknown', reason: 'The recording does not provide an artifact to verify.' };
  try {
    const text = readFileSync(childPath(directory, check.path), 'utf8');
    const ok = (check.includes === undefined || text.includes(check.includes)) &&
      (check.equals === undefined || text === check.equals);
    return ok ? { status: 'passed', reason: 'The artifact meets the scenario condition.' }
      : { status: 'failed', reason: 'The artifact contents do not meet the scenario condition.' };
  } catch (error) {
    if (error.code === 'ENOENT') return { status: 'failed', reason: 'The expected artifact is missing.' };
    return { status: 'unknown', reason: 'The artifact could not be read.' };
  }
}

function npmCodexEntry(directory) {
  const entry = join(directory, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  return existsSync(entry) ? entry : undefined;
}

function codexCommand(override) {
  if (override) {
    const path = resolve(override);
    if (/\.[cm]?js$/i.test(path)) return [process.execPath, path];
    if (/\.cmd$/i.test(path)) {
      const entry = npmCodexEntry(dirname(path));
      if (entry) return [process.execPath, entry];
      throw new Error('Set --codex to a Codex executable or JavaScript launcher.');
    }
    return [path];
  }
  if (process.platform !== 'win32') return ['codex'];
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const executable = join(directory, 'codex.exe');
    if (existsSync(executable)) return [executable];
    const entry = npmCodexEntry(directory);
    if (entry) return [process.execPath, entry];
  }
  return ['codex.exe'];
}

function codexDiagnostic(child) {
  if (child.error?.code === 'ENOENT') return 'The Codex executable could not be found.';
  if (child.error?.code === 'ETIMEDOUT') return 'Codex timed out.';
  if (child.error?.code === 'ENOBUFS') return 'The Codex trace exceeded the size limit.';
  if (child.error) return `Could not start Codex (${child.error.code ?? 'process error'}).`;
  if (/\b401\b|unauthori[sz]ed|not logged in|authentication required/i.test(child.stderr ?? '')) {
    return 'Codex could not authenticate.';
  }
  if (child.signal) return 'The Codex process was interrupted.';
  if (child.status !== 0) return `Codex exited with code ${child.status}.`;
}

function runCodex({ command, fixture, catalog, scenario, scope, runId, timeout, runtimeTrace }) {
  const parent = realpathSync(tmpdir());
  const copy = mkdtempSync(join(parent, 'rules-heatmap-eval-'));
  let capture;
  try {
    cpSync(fixture, copy, {
      recursive: true,
      filter: (source) => {
        if (basename(source).toLowerCase() === '.git' && source !== fixture) return false;
        if (lstatSync(source).isSymbolicLink()) throw new Error('The fixture contains a symbolic link.');
        return true;
      },
    });
    for (const { path, text } of catalog.documents) {
      const destination = resolve(copy, path);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, text);
    }
    if (runtimeTrace) {
      try {
        capture = mkdtempSync(join(parent, 'rules-heatmap-runtime-'));
      } catch {
        // A temporary capture failure must not block the ordinary JSONL run.
      }
    }
    const [executable, ...launcher] = command;
    const child = spawnSync(executable, [...launcher, 'exec', '--json', '--sandbox', 'workspace-write',
      '--skip-git-repo-check', '-'], {
      cwd: copy, input: scenario.prompt, encoding: 'utf8',
      windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024,
      env: capture ? { ...process.env, CODEX_ROLLOUT_TRACE_ROOT: capture } : undefined,
    });
    const context = { scope, runId, root: copy, classification: catalog.classification };
    const decoded = decodeTrace(child.stdout ?? '', { ...context, source: 'codex' });
    const runtimeEvents = capture && decoded.thread && collectRuntimeEvidence(capture, command,
      { ...context, thread: decoded.thread }, Math.min(timeout, 30_000));
    const runtimeUnavailable = runtimeTrace && !runtimeEvents;
    const events = runtimeEvents
      ? [...runtimeEvents, ...decoded.events.filter(({ kind }) => kind === 'skill')] : decoded.events;
    if (runtimeUnavailable) {
      events.push(normalizedEvent({ ...scope, runId, source: 'codex-runtime', sessionId: decoded.thread,
        sourceId: 'runtime-unavailable', kind: 'uncertain',
        summary: 'The local Codex trace was unavailable or incomplete.' }));
    }
    const diagnostic = codexDiagnostic(child);
    return {
      ...decoded, status: child.error?.code === 'ENOBUFS' ? 'incomplete' : diagnostic ? 'failed' : decoded.status,
      events,
      coverage: runtimeUnavailable ? 'partial' : undefined,
      diagnostic: diagnostic ?? (runtimeUnavailable
        ? 'The local Codex trace was unavailable or incomplete. JSONL events were used.' : undefined),
      artifact: artifactCheck(copy, scenario.check),
    };
  } finally {
    try {
      if (capture && existsSync(capture) && within(parent, capture) && realpathSync(capture) === capture) {
        rmSync(capture, { recursive: true, force: true });
      }
    } finally {
      if (within(parent, realpathSync(copy))) rmSync(copy, { recursive: true, force: true });
    }
  }
}

function readReplay(root, scenario, variant) {
  const entry = scenario.replay?.[variant];
  if (!entry?.trace) return {};
  try {
    return { entry, trace: readFileSync(childPath(root, entry.trace), 'utf8') };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EACCES') return { entry };
    throw error;
  }
}

export function importSuite(store, filename, executor, { codex, onlyCase, repeat = 1, timeout = 600_000, runtimeTrace } = {}) {
  if (!['replay', 'codex'].includes(executor)) throw new Error('The executor must be replay or codex.');
  if (runtimeTrace && executor !== 'codex') throw new Error('--runtime-trace requires --executor codex.');
  if (!Number.isSafeInteger(repeat) || repeat < 1 || repeat > 100 ||
      !Number.isSafeInteger(timeout) || timeout < 1) throw new Error('Provide a valid repeat count and timeout.');
  const manifest = realpathSync(filename);
  const root = dirname(manifest);
  const suite = readJson(manifest);
  if (suite?.version !== 1 || typeof suite.id !== 'string' || !suite.id) {
    throw new Error('Expected a version 1 suite with an ID.');
  }
  const variants = entriesWithIds(suite.variants, 'variants').map(({ id, catalog }) => {
    const { root: _localRoot, ...instructions } = loadCatalog(childPath(root, catalog));
    return { id, catalog: instructions };
  });
  const cases = entriesWithIds(suite.cases, 'scenarios').filter(({ id }) => !onlyCase || id === onlyCase);
  if (!cases.length) throw new Error('The suite does not contain this scenario.');
  const command = executor === 'codex' ? codexCommand(codex) : undefined;
  const jobs = variants.flatMap(({ id: variant, catalog }) => cases.map((scenario) => {
    const fixture = childPath(root, scenario.fixture);
    if (typeof scenario.prompt !== 'string' || !scenario.prompt.trim()) throw new Error('The scenario does not specify a task.');
    const replay = executor === 'replay' ? readReplay(root, scenario, variant) : undefined;
    const artifact = replay ? artifactCheck(
      replay.entry?.artifactRoot ? childPath(root, replay.entry.artifactRoot) : null, scenario.check,
    ) : undefined;
    return { variant, catalog, scenario, fixture, replay, artifact };
  }));
  const codexBatch = executor === 'codex' ? randomUUID() : undefined;
  const replayBatches = new Map();
  if (!codexBatch) {
    const recordings = new Map(cases.map((scenario) => [scenario.id, [suite.version, suite.id, scenario]]));
    for (const { variant, catalog, scenario, replay, artifact } of jobs) {
      recordings.get(scenario.id).push([
        variant, catalog, replay.trace === undefined ? null : digest(replay.trace), artifact,
      ]);
    }
    for (const [caseId, recording] of recordings) replayBatches.set(caseId, digest(JSON.stringify(recording)));
  }
  for (const { variant, catalog, scenario, fixture, replay, artifact } of jobs) {
    const batch = codexBatch ?? replayBatches.get(scenario.id);
    const scope = { mode: 'eval', project: catalog.project, suite: suite.id, variant };
    const catalogId = store.putCatalog(catalog, scope);
    const applicability = Object.fromEntries(Object.entries(scenario.applicability ?? {})
      .filter(([, value]) => typeof value === 'boolean'));
    for (let iteration = 1; iteration <= repeat; iteration++) {
      const id = digest(JSON.stringify([scope, scenario.id, iteration, executor, batch]));
      const run = {
        ...scope, id, catalogId, caseId: scenario.id, repeat: iteration, batch, executor,
        applicability, globalInstructions: 'unknown', sandbox: executor === 'codex' ? 'workspace-write' : null,
        model: null, usage: null,
      };
      let outcome;
      if (executor === 'codex') {
        store.write({ run });
        outcome = runCodex({ command, fixture, catalog, scenario, scope, runId: id, timeout, runtimeTrace });
      } else {
        outcome = {
          ...decodeTrace(replay.trace ?? '', {
            scope, runId: id, root: fixture, classification: catalog.classification, source: executor,
          }),
          diagnostic: replay.trace === undefined ? 'No replay recording exists for this scenario.' : undefined,
          artifact,
        };
      }
      const { thread, events, model, diagnostic, ...result } = outcome;
      store.write({
        run: { ...run, ...result, sessionId: thread, model: model ?? null,
          coverage: result.status === 'completed' && result.coverage !== 'partial' && replay?.entry?.coverage !== 'partial'
            ? 'complete' : 'partial',
          diagnostic: diagnostic ?? (result.status === 'completed' ? undefined
            : result.status === 'failed' ? 'The runtime reported that the task failed.'
              : 'The trace is invalid or does not contain a completed turn.'),
        },
        events,
      });
    }
  }
}
