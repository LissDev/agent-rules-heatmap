import { randomBytes } from 'node:crypto';
import { digest } from './catalog.mjs';

const tokenPattern = '^[a-f0-9]{32}$';
const revisionPattern = '^[a-f0-9]{64}$';
const boundedText = { type: 'string', minLength: 1, maxLength: 512, pattern: '\\S' };
const objectShape = (properties, required = Object.keys(properties)) => ({
  type: 'object', additionalProperties: false, properties, required,
});
const referenceShape = objectShape({
  path: boundedText,
  id: boundedText,
  revision: { type: 'string', pattern: revisionPattern },
});
const entryShape = objectShape({
  action: boundedText,
  artifact: boundedText,
  references: { type: 'array', minItems: 1, maxItems: 8, items: referenceShape },
});

export const reportTokenShape = { type: 'string', pattern: tokenPattern };
export const selfReportTool = {
  name: 'record_rule_usage',
  description: 'Add actions to a self-report. Use finalize: false while working and finalize: true to close it. The closing entries array may be empty.',
  inputSchema: objectShape({
    reportToken: reportTokenShape,
    entries: { type: 'array', maxItems: 16, items: entryShape },
    finalize: { type: 'boolean', default: true },
  }, ['reportToken', 'entries']),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

function recordId(runId, actor, kind) {
  return digest(JSON.stringify([runId, actor, kind]));
}

export function selfReportId({ runId, actor }) {
  return recordId(runId, actor, 'selfReport');
}

function reportEvent({ runId, actor }, status, entries) {
  const kind = 'selfReport';
  return { id: selfReportId({ runId, actor }), kind, runId, actor, status, entries };
}

function instructions(reportToken) {
  return 'After each meaningful step, save its claims immediately using record_rule_usage with finalize: false. ' +
    'Use map_summary with your reportToken to look up section path, id and revision. ' +
    'For each claim, provide a concrete action, where the result can be seen (artifact), and references. ' +
    'At the end, close the report with finalize: true and any remaining entries, or entries: [] if none remain. ' +
    'Use this token only in the reporting tools. ' +
    `reportToken: ${reportToken}`;
}

export function createSelfReportContext(store, run, scope, catalog, actor, connection) {
  const kind = 'selfReportContext';
  const event = { id: recordId(run.id, actor, kind), kind, runId: run.id, actor,
    reportToken: randomBytes(16).toString('hex'),
    connection: connection && { root: connection.root, mode: connection.mode, generation: connection.generation } };
  if (!store.write({ run, connection, observation: { scope, catalog, normalize: () => event } })) return;
  return readSelfReportContext(store, run.id, actor);
}

export function startSelfReport(store, run, scope, catalog, actor, hookEventName, connection) {
  const context = createSelfReportContext(store, run, scope, catalog, actor, connection);
  if (!context) return;
  const { reportToken } = context;
  return { hookSpecificOutput: { hookEventName, additionalContext: instructions(reportToken) } };
}

export function readSelfReportContext(store, runId, actor = null) {
  const context = store.event(recordId(runId, actor, 'selfReportContext'));
  if (context && store.reportContext(context.reportToken)) return context;
}

export function readSelfReport(store, runId, actor = null) {
  return store.event(selfReportId({ runId, actor }));
}

export function hasSelfReportContext(store, runId, actor) {
  return Boolean(readSelfReportContext(store, runId, actor));
}

export function sealSelfReport(context, report) {
  if (!report) return reportEvent(context, 'incomplete', []);
  return report.status === 'draft' ? { ...report, status: 'incomplete' } : report;
}

export function interruptSelfReport(store, runId, connection) {
  const context = readSelfReportContext(store, runId);
  if (!context) return;
  store.updateEvent(selfReportId(context), (report) => sealSelfReport(context, report), connection);
}

export function finishSelfReport(store, runId, actor, alreadyContinued, connection) {
  const context = readSelfReportContext(store, runId, actor);
  if (!context) return;
  const id = selfReportId(context);
  if (!alreadyContinued) {
    const report = store.event(id);
    if (report && report.status !== 'draft') return;
    return { decision: 'block', reason: 'Close the self-report now with record_rule_usage and finalize: true. ' +
      'Include any remaining claims or pass entries: []. Use this token only in the reporting tools. ' +
      `reportToken: ${context.reportToken}` };
  }
  store.updateEvent(id, (report) =>
    report ? sealSelfReport(context, report) : reportEvent(context, 'missing', []), connection);
}

function claimKey({ action, artifact, references }) {
  return JSON.stringify([action, artifact, references.map(({ path, id, revision }) =>
    JSON.stringify([path, id, revision])).sort()]);
}

export function recordRuleUsage(store, { reportToken, entries, finalize }) {
  return store.updateReport(reportToken, (context, report) => {
    const references = new Set(context.catalog.documents.flatMap(({ path, sections }) =>
      sections.map(({ id, revision }) => JSON.stringify([path, id, revision]))));
    if (entries.some((entry) => entry.references.some(({ path, id, revision }) =>
      !references.has(JSON.stringify([path, id, revision]))))) {
      return { error: 'The section or revision is not in this turn’s catalog.' };
    }
    const status = finalize === false ? 'draft' : 'reported';
    if (report?.status === 'reported' && status === 'reported') {
      const savedClaims = new Set(report.entries.map(claimKey));
      if (finalize === undefined || entries.every((entry) => savedClaims.has(claimKey(entry)))) {
        return { recorded: true, duplicate: true };
      }
    }
    if (report && report.status !== 'draft') return { error: 'This self-report is already closed.' };
    const claims = new Map((report?.entries ?? []).map((entry) => [claimKey(entry), entry]));
    for (const entry of entries) {
      const key = claimKey(entry);
      if (!claims.has(key)) claims.set(key, entry);
    }
    if (status === report?.status && claims.size === report.entries.length) return { recorded: true };
    return { recorded: true, report: reportEvent(context, status, [...claims.values()]) };
  });
}

export function abortSelfReport(store, reportToken) {
  return store.updateReport(reportToken, (context, report) => {
    if (report?.status === 'incomplete') return { recorded: true, duplicate: true };
    if (report && report.status !== 'draft') return { error: 'This self-report is already closed.' };
    return { recorded: true, report: sealSelfReport(context, report) };
  });
}
