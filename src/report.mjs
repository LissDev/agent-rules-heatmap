import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const material = (name) => readFileSync(new URL(`./report/${name}`, import.meta.url), 'utf8');

function pick(value, fields) {
  return Object.fromEntries(fields.map((field) => [field, value[field]]));
}

function displaySnapshot({ documents, runs, comparisons, pendingActivation }) {
  const columns = ['id', 'mode', 'project', 'suite', 'variant', 'caseId', 'status', 'executor', 'client',
    'coverage', 'usage', 'usageCoverage', 'model', 'globalInstructions', 'diagnostic'];
  return {
    documents: documents.map((file) => ({
      ...pick(file, ['scope', 'path', 'text', 'revision', 'current', 'skill', 'bindingRevision', 'documentKey']),
      sections: file.sections.map((section) => ({
        ...pick(section, ['id', 'start', 'end', 'text', 'counts', 'rate', 'unknownApplicable', 'unknownApplicability']),
        detector: section.detector && { type: section.detector.type },
        selfReports: section.selfReports?.map((claim) => pick(claim, ['runId', 'actor', 'status', 'action', 'artifact'])),
        assessments: section.assessments.map((assessment) => ({
          ...pick(assessment, ['runId', 'caseId', 'status', 'reason']),
          evidence: assessment.evidence.map((event) =>
            pick(event, ['id', 'source', 'kind', 'order', 'time', 'summary', 'test', 'outcome'])),
        })),
      })),
      activation: file.activation && { runs: file.activation.runs.map(({ types }) => ({ types })) },
    })),
    runs: runs.map((run) => ({
      ...pick(run, columns),
      artifact: run.artifact && pick(run.artifact, ['status', 'reason']),
      selfReports: run.selfReports?.map(({ actor, status, entries }) => ({ actor, status, entryCount: entries.length })),
    })),
    comparisons: comparisons?.map((comparison) => ({
      ...pick(comparison, ['project', 'suite', 'left', 'right', 'totals', 'rules']),
      pairs: comparison.pairs.map(({ caseId, repeat, left, right, usageDelta }) => ({
        caseId, repeat, usageDelta,
        left: left && { status: left.status, artifact: left.artifact && { status: left.artifact.status } },
        right: right && { status: right.status, artifact: right.artifact && { status: right.artifact.status } },
      })),
    })),
    pendingActivation,
  };
}

export function serializeSnapshot(snapshot) {
  return JSON.stringify(displaySnapshot(snapshot)).replaceAll('<', '\\u003c');
}

export function renderReport(snapshot, { live = false } = {}) {
  const inserts = {
    CSS: material('style.css'),
    SNAPSHOT: serializeSnapshot(snapshot),
    JS: material('page.js').replace('/*@@RUSSIAN@@*/ {}', () =>
      JSON.stringify(JSON.parse(material('locales/ru.json'))).replaceAll('<', '\\u003c')),
    CONNECT: live ? "connect-src 'self'; " : '',
    LIVE_STATUS: live ? '<p id="live-status" role="status"></p>' : '',
  };
  return material('index.html').replace(/@@(CSS|SNAPSHOT|JS|CONNECT|LIVE_STATUS)@@/g, (_, key) => inserts[key]);
}

function fileLocation(path) {
  const absolute = resolve(path);
  const file = statSync(absolute, { bigint: true, throwIfNoEntry: false });
  const directory = dirname(absolute);
  const physical = file ? realpathSync(absolute)
    : statSync(directory, { throwIfNoEntry: false }) ? join(realpathSync(directory), basename(absolute)) : absolute;
  return { name: physical.toLowerCase(), file };
}

export function checkReportOutput(outputPath, databasePath) {
  const output = fileLocation(outputPath);
  for (const suffix of ['', '-wal', '-shm']) {
    const input = fileLocation(databasePath + suffix);
    const sameInode = output.file?.ino && input.file?.ino === output.file.ino && input.file.dev === output.file.dev;
    if (output.name === input.name || sameInode) throw new Error('Specify a separate output file for the report.');
  }
}

export function writeReport(outputPath, snapshot) {
  const html = renderReport(snapshot);
  mkdirSync(dirname(outputPath), { recursive: true });
  const directory = realpathSync(dirname(outputPath));
  const temporary = join(directory, `.report-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, html, { encoding: 'utf8', flag: 'wx' });
    renameSync(temporary, join(directory, basename(outputPath)));
  } finally {
    rmSync(temporary, { force: true });
  }
}
