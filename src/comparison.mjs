export const usageFields = ['input_tokens', 'cached_input_tokens', 'output_tokens',
  'reasoning_output_tokens', 'total_tokens'];

function pairKey(run) {
  return JSON.stringify([run.caseId, run.repeat, run.executor, run.batch]);
}

function pairSide(run) {
  const { id, status, artifact, usage } = run;
  return { id, status, artifact, usage };
}

function compareVariants({ documents, runs }, { project, suite, left, right }) {
  const candidates = runs.filter((run) => run.mode === 'eval' && run.project === project && run.suite === suite);
  const leftRuns = candidates.filter((run) => run.variant === left);
  const rightRuns = new Map(candidates.filter((run) => run.variant === right).map((run) => [pairKey(run), run]));
  const totals = { pairs: 0, completedPairs: 0, usage: {} };
  for (const field of usageFields) totals.usage[field] = { pairs: 0, delta: null };
  const pairs = [];
  for (const a of leftRuns) {
    const b = rightRuns.get(pairKey(a));
    if (!b) continue;
    const { caseId, repeat, executor, batch } = a;
    let usageDelta = null;
    if (a.status === 'completed' && b.status === 'completed') {
      totals.completedPairs++;
      for (const field of usageFields) {
        if (!Number.isFinite(a.usage?.[field]) || !Number.isFinite(b.usage?.[field])) continue;
        const delta = b.usage[field] - a.usage[field];
        totals.usage[field].pairs++;
        totals.usage[field].delta = (totals.usage[field].delta ?? 0) + delta;
        usageDelta ??= {};
        usageDelta[field] = delta;
      }
    }
    pairs.push({ caseId, repeat, executor, batch, left: pairSide(a), right: pairSide(b), usageDelta });
  }
  totals.pairs = pairs.length;
  const sideIds = {
    [left]: new Set(pairs.map((pair) => pair.left.id)),
    [right]: new Set(pairs.map((pair) => pair.right.id)),
  };
  const rules = new Map();
  for (const { scope, path, sections } of documents) {
    if (scope.mode !== 'eval' || scope.project !== project || scope.suite !== suite || !Object.hasOwn(sideIds, scope.variant)) continue;
    const side = scope.variant === left ? 'left' : 'right';
    for (const { id, detector, revision, assessments } of sections) {
      if (!detector) continue;
      const key = JSON.stringify([path, id]);
      if (!rules.has(key)) rules.set(key, { id, path, left: null, right: null, revisions: { left: [], right: [] } });
      const row = rules.get(key);
      if (!row.revisions[side].includes(revision)) row.revisions[side].push(revision);
      const counts = row[side] ??= { met: 0, missed: 0, unknown: 0, notApplicable: 0 };
      for (const { runId, status } of assessments) {
        if (sideIds[scope.variant].has(runId)) counts[status]++;
      }
    }
  }
  return { project, suite, left, right, pairs, totals, rules: [...rules.values()] };
}

export function listComparisons(snapshot) {
  const groups = new Map();
  for (const { mode, project, suite, variant } of snapshot.runs) {
    if (mode !== 'eval') continue;
    const key = JSON.stringify([project, suite]);
    if (!groups.has(key)) groups.set(key, { project, suite, variants: new Set() });
    groups.get(key).variants.add(variant);
  }
  const comparisons = [];
  for (const { project, suite, variants } of groups.values()) {
    const sorted = [...variants].sort();
    for (let i = 0; i < sorted.length; i++) {
      for (const right of sorted.slice(i + 1)) {
        comparisons.push(compareVariants(snapshot, { project, suite, left: sorted[i], right }));
      }
    }
  }
  return comparisons;
}

export function selectComparison(snapshot, { left, right }) {
  if (left === right) throw new Error('Choose two different variants to compare.');
  const matching = snapshot.comparisons.filter((candidate) =>
    [candidate.left, candidate.right].includes(left) && [candidate.left, candidate.right].includes(right));
  if (matching.length !== 1) throw new Error(matching.length
    ? 'Specify the project and suite for this comparison.'
    : 'The selected suite has no matching variant pair.');
  const { project, suite } = matching[0];
  return matching[0].left === left ? matching[0] : compareVariants(snapshot, { project, suite, left, right });
}
