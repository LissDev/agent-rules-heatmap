import { digest, isCurrent } from './catalog.mjs';
import { listComparisons } from './comparison.mjs';

function relation(left, right) {
  if (left.source === right.source && Number.isFinite(left.order) && Number.isFinite(right.order)) {
    if ((left.endOrder ?? left.order) < right.order) return -1;
    if ((right.endOrder ?? right.order) < left.order) return 1;
    return null;
  }
  const a = Date.parse(left.time);
  const b = Date.parse(right.time);
  return Number.isFinite(a) && Number.isFinite(b) && a !== b ? Math.sign(a - b) : null;
}

function assess(section, run, observations) {
  const { detector } = section;
  const edits = observations.filter(({ kind }) => kind === 'edit');
  const candidateTests = observations.filter(({ kind, test }) => kind === 'test' && (!detector.test || detector.test === test));
  const tests = candidateTests.filter(({ outcome }) => outcome === 'passed' || outcome === 'failed');
  const uncertain = observations.filter((event) => event.kind === 'uncertain' ||
    (event.kind === 'test' && !tests.includes(event) && candidateTests.includes(event)));
  const expected = run.applicability?.[section.id];
  const before = detector.type === 'testBeforeEdit';
  const priorTest = detector.applicability === 'priorTest';
  const beforeEdit = ({ test, edit }) => relation(test, edit) === -1;
  const afterEdit = ({ test, edit }) => relation(test, edit) === 1;
  const pairs = edits.flatMap((edit) => tests.map((test) => ({ edit, test })));
  const beforePairs = pairs.filter(beforeEdit);
  const observedApplicable = edits.length > 0 && (!priorTest || beforePairs.length > 0);
  const applicability = expected === false ? 'no' : expected === true || observedApplicable ? 'yes' : 'unknown';
  const complete = run.status === 'completed' && run.coverage === 'complete';
  const verdict = (status, reason, events = [], applicable = applicability) => ({
    runId: run.id, caseId: run.caseId, status, applicability: applicable, reason,
    evidence: [...new Set(events)].slice(0, 8),
  });
  if (expected === false) return verdict('notApplicable', 'The scenario marked this rule as inapplicable.');
  if (run.status !== 'completed') {
    return verdict('unknown', 'A completed trace did not confirm task execution.', [...edits, ...tests, ...uncertain]);
  }
  if (!edits.length || (priorTest && !beforePairs.length && expected !== true)) {
    if (expected !== true && complete && !uncertain.length &&
        (!edits.length || !pairs.some(({ test, edit }) => relation(test, edit) === null))) {
      return verdict('notApplicable', priorTest && edits.length
        ? 'No matching test run was observed before the edit.'
        : 'The completed trace contains no production edits.', [], 'no');
    }
    return verdict('unknown', 'There is insufficient evidence to confirm the condition.', [...edits, ...tests, ...uncertain]);
  }
  const beforeAllEdits = tests.find((test) => edits.every((edit) => relation(test, edit) === -1));
  const sameTest = detector.sameTest === true;
  const needsPriorTest = priorTest || sameTest;
  const beforeSameEdit = ({ edit, test }) => beforePairs.find((earlier) =>
    earlier.edit === edit && (!sameTest || earlier.test.test === test.test));
  const after = pairs.filter(afterEdit).find((pair) => !needsPriorTest || beforeSameEdit(pair));
  // An unclassified action before the first confirmed test could itself have
  // changed production files, so it leaves the first edit unidentified.
  if (before && beforeAllEdits && !uncertain.some((event) => relation(event, beforeAllEdits) !== 1)) {
    return verdict('met', 'A test ran before the first observed production edit.', [beforeAllEdits, edits[0]]);
  }
  if (!before && after) {
    return verdict('met', sameTest ? 'The same test ran before and after the edit.'
      : 'A matching test ran after the edit.', [
      ...(needsPriorTest ? [beforeSameEdit(after).test] : []),
      after.edit, after.test,
    ]);
  }
  if (complete && !uncertain.length && !pairs.some(({ test, edit }) => relation(test, edit) === null)) {
    return verdict('missed', before
      ? 'The first observed production edit was not preceded by a matching test run.'
      : 'The completed trace lacks the required test run after the production edit.', [...edits, ...tests]);
  }
  return verdict('unknown', 'Action order or trace coverage could not be confirmed.', [...edits, ...candidateTests, ...uncertain]);
}

function matchingScope(scope, filters) {
  return ['mode', 'project', 'suite', 'variant'].every((key) => filters[key] === undefined || scope[key] === filters[key]);
}

export function analyze({ catalogs, runs, events }, filters = {}) {
  const documents = new Map();
  const byCatalog = new Map();
  for (const { id, scope, catalog } of catalogs) {
    if (!matchingScope(scope, filters)) continue;
    const related = [];
    for (const doc of catalog.documents) {
      if (filters.revision !== undefined && filters.revision !== doc.revision) continue;
      const bindingRevision = digest(JSON.stringify(doc.sections));
      const key = digest(JSON.stringify([scope, doc.path, doc.revision, bindingRevision]));
      if (filters.documentKey !== undefined && filters.documentKey !== key) continue;
      if (!documents.has(key)) {
        const { path, text, revision, skill } = doc;
        const lines = text.split('\n');
        documents.set(key, {
          scope, path, text, revision, skill, bindingRevision,
          documentKey: key, current: isCurrent(catalog.root, doc),
          sections: doc.sections.map((section) => ({ ...section,
            text: lines.slice(section.start - 1, section.end).join('\n'), assessments: [],
          })),
          activation: skill ? { runs: [] } : undefined,
        });
      }
      related.push(documents.get(key));
    }
    if (related.length || (filters.revision === undefined && filters.documentKey === undefined)) byCatalog.set(id, related);
  }
  const observationsByRun = new Map();
  const waitingByTurn = new Map();
  const telemetryTurns = new Map();
  const rootReportingRuns = new Set();
  const childReportingRuns = new Set();
  for (const event of events) {
    if (event.kind === 'selfReportContext') {
      (event.actor === null ? rootReportingRuns : childReportingRuns).add(event.runId);
      continue;
    }
    const byKey = event.runId ? observationsByRun : waitingByTurn;
    const key = event.runId ?? JSON.stringify([event.sessionId, event.turnId]);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(event);
    if (!event.runId && event.source === 'otlp' && event.kind === 'skill' && event.sessionId && event.turnId) {
      if (!telemetryTurns.has(event.sessionId)) telemetryTurns.set(event.sessionId, new Set());
      telemetryTurns.get(event.sessionId).add(event.turnId);
    }
  }
  const matchingRuns = runs.filter((run) => byCatalog.has(run.catalogId)).map((run) => {
    const selfReports = (observationsByRun.get(run.id) ?? []).filter(({ kind }) => kind === 'selfReport')
      .map(({ actor, status, entries }) => ({ actor, status, entries }));
    return selfReports.length ? { ...run, selfReports } : run;
  });
  const runsByTurn = new Map();
  const runsBySession = new Map();
  for (const run of runs) {
    if (!run.sessionId) continue;
    runsBySession.set(run.sessionId, runsBySession.has(run.sessionId) ? null : run);
    if (!run.turnId) continue;
    const key = JSON.stringify([run.sessionId, run.turnId]);
    runsByTurn.set(key, runsByTurn.has(key) ? null : run);
  }
  let pendingActivation = 0;
  for (const [turn, signals] of waitingByTurn) {
    const { sessionId, turnId } = signals[0];
    let run = runsByTurn.get(turn);
    const observedTurns = telemetryTurns.get(sessionId);
    if (!run && observedTurns?.size === 1 && observedTurns.has(turnId)) {
      const candidate = runsBySession.get(sessionId);
      if (candidate?.executor === 'codex' && candidate.mode === 'eval' && !candidate.turnId &&
          candidate.status === 'completed' && candidate.usageCoverage?.turns === 1) run = candidate;
    }
    if (run) {
      if (!observationsByRun.has(run.id)) observationsByRun.set(run.id, []);
      observationsByRun.get(run.id).push(...signals);
    } else {
      pendingActivation += signals.filter(({ kind }) => kind === 'skill').length;
    }
  }
  for (const run of matchingRuns) {
    const observations = observationsByRun.get(run.id) ?? [];
    const childOnly = childReportingRuns.has(run.id) && !rootReportingRuns.has(run.id);
    for (const doc of byCatalog.get(run.catalogId)) {
      if (doc.skill) {
        const signals = observations.filter(({ kind, skill }) => kind === 'skill' && skill === doc.skill);
        const types = [...new Set(signals.map(({ invocation }) => invocation))].sort();
        if (types.length) doc.activation.runs.push({ runId: run.id, types, evidence: signals.slice(0, 8) });
      }
      for (const section of doc.sections) {
        for (const { actor, status, entries } of run.selfReports ?? []) {
          for (const { action, artifact, references } of entries) {
            if (references.some(({ path, id, revision }) =>
              path === doc.path && id === section.id && revision === section.revision)) {
              (section.selfReports ??= []).push({ runId: run.id, actor, status, action, artifact });
            }
          }
        }
        if (section.detector && !childOnly && (run.mode !== 'project' || run.status === 'completed')) {
          section.assessments.push(assess(section, run, observations));
        }
      }
    }
  }
  for (const doc of documents.values()) {
    for (const section of doc.sections) {
      const counts = { met: 0, missed: 0, unknown: 0, notApplicable: 0 };
      let unknownApplicable = 0;
      let unknownApplicability = 0;
      for (const assessment of section.assessments) {
        counts[assessment.status]++;
        if (assessment.status === 'unknown') {
          if (assessment.applicability === 'yes') unknownApplicable++;
          else unknownApplicability++;
        }
      }
      const denominator = counts.met + counts.missed;
      Object.assign(section, {
        counts, numerator: counts.met, denominator, rate: denominator ? counts.met / denominator : null,
        unknownApplicable, unknownApplicability,
      });
    }
  }
  const snapshot = { documents: [...documents.values()], runs: matchingRuns, pendingActivation };
  return { ...snapshot, comparisons: listComparisons(snapshot) };
}

export function summarize(snapshot) {
  return {
    sections: snapshot.documents.flatMap(({ path, current, revision, scope, documentKey, bindingRevision, sections }) =>
      sections.map(({ assessments, ...section }) => ({
        ...section, path, current, documentRevision: revision, scope, documentKey, bindingRevision, evidence: assessments,
      }))),
    activations: snapshot.documents.filter(({ skill }) => skill).map(({ path, skill, scope, activation }) => ({
      path, skill, scope, ...activation,
    })),
    runs: snapshot.runs,
    pendingActivation: snapshot.pendingActivation,
    comparisons: snapshot.comparisons,
  };
}
