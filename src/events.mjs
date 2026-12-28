import { isAbsolute, relative, resolve } from 'node:path';
import { digest, within } from './catalog.mjs';

export function normalizedEvent({ source, sourceId, runId, mode, project, sessionId, turnId,
  order, endOrder, time, receivedAt, kind, summary, test, outcome, skill, invocation }) {
  const identity = [source, runId, sessionId, turnId, sourceId, kind];
  return {
    version: 1, id: digest(JSON.stringify(identity)), runId, mode, project, sessionId, turnId,
    source, order, endOrder, time, receivedAt, kind, summary, test, outcome, skill, invocation,
  };
}

function commandBody(command) {
  const shell = /^(?:"[^"]+"|'[^']+'|\S+)(?:\s+-No(?:Logo|Profile))*\s+(?:-lc|-c|-Command)\s+(['"])([\s\S]*)\1$/i;
  return command.trim().match(shell)?.[2].trim() ?? command.trim();
}

export function classifyCommand(command, exitCode, classification, output = '') {
  const body = typeof command === 'string' ? commandBody(command) : '';
  const test = classification.testCommands.find(({ pattern }) => new RegExp(pattern).test(body));
  if (!test) return { kind: 'uncertain', summary: 'The command could not be classified.' };
  let outcome = 'unknown';
  if (exitCode === 0) outcome = 'passed';
  else if (exitCode === 1 && typeof output === 'string') {
    const nodeAssertion = /^[ \t]*(?:code:[ \t]*['"]?ERR_ASSERTION['"]?[ \t]*$|name:[ \t]*['"]?AssertionError['"]?[ \t]*$|AssertionError(?:\s*\[ERR_ASSERTION\])?:)/m.test(output);
    const junitAssertion = /^JUnit version \S+$/m.test(output) &&
      /^\d+\) (?!initializationError\()[^\r\n]+\([^\r\n()]+\)\r?\njava\.lang\.AssertionError(?::|$)/m.test(output) &&
      /^FAILURES!!!\r?\nTests run: [1-9]\d*,[ \t]+Failures: [1-9]\d*$/m.test(output);
    const gradleJvmAssertion = /^> Task :(?:\S+:)?jvmTest FAILED$/m.test(output) &&
      /^\S+\[jvm\] > (?!initializationError\[jvm\])[^\r\n]+\[jvm\] FAILED\r?\n[ \t]+java\.lang\.AssertionError at \S+$/m.test(output) &&
      /^[1-9]\d* tests? completed, [1-9]\d* failed$/m.test(output);
    if (nodeAssertion || junitAssertion || gradleJvmAssertion) outcome = 'failed';
  }
  return { kind: 'test', test: test.id, outcome,
    summary: outcome === 'unknown' ? 'The test command was recognized, but its outcome was unconfirmed.'
      : 'A recognized test command ran.' };
}

export function classifyEdits(paths, root, classification) {
  if (!Array.isArray(paths) || !paths.length) return { kind: 'uncertain', summary: 'The edited file paths are unknown.' };
  const matchers = classification.productionPaths.map((pattern) => new RegExp(pattern));
  let count = 0;
  for (const path of paths) {
    if (typeof path !== 'string') continue;
    const absolute = resolve(root, path);
    if (!within(root, absolute)) continue;
    const projectPath = relative(root, absolute).replaceAll('\\', '/');
    if (matchers.some((matcher) => matcher.test(projectPath))) count++;
  }
  if (count) return { kind: 'edit', summary: `Observed production file edits: ${count}.` };
  if (paths.some((path) => typeof path !== 'string' || (isAbsolute(path) && !within(root, path)))) {
    return { kind: 'uncertain', summary: 'Some edited paths could not be linked to the project.' };
  }
}
