import { usageFields } from './comparison.mjs';
import { classifyCommand, classifyEdits, normalizedEvent } from './events.mjs';

function tokenUsage(turns) {
  const fields = {};
  const usage = {};
  for (const field of usageFields) {
    const available = turns.map((turn) => turn?.[field]).filter((value) => Number.isSafeInteger(value) && value >= 0);
    if (!available.length) continue;
    fields[field] = available.length;
    if (available.length === turns.length) usage[field] = available.reduce((sum, value) => sum + value, 0);
  }
  return {
    usage: Object.keys(usage).length ? usage : null,
    usageCoverage: { turns: turns.length, fields },
  };
}

export function decodeTrace(trace, { scope, runId, root, classification, source }) {
  let malformed = false;
  let thread;
  let turnActive = false;
  let failed = false;
  let model;
  const turns = [];
  const observations = [];
  const starts = new Map();
  for (const [order, line] of trace.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      malformed = true;
      continue;
    }
    if (!record || typeof record.type !== 'string') {
      malformed = true;
      continue;
    }
    switch (record.type) {
      case 'thread.started':
        if (thread || typeof record.thread_id !== 'string' || !record.thread_id) malformed = true;
        else thread = record.thread_id;
        if (typeof record.model === 'string') model = record.model;
        break;
      case 'turn.started':
        if (turnActive) malformed = true;
        turnActive = true;
        if (typeof record.model === 'string') model = record.model;
        break;
      case 'turn.completed':
        if (!turnActive) malformed = true;
        else turns.push(record.usage);
        if (starts.size) malformed = true;
        starts.clear();
        turnActive = false;
        break;
      case 'turn.failed':
        failed = true;
        turnActive = false;
        break;
      case 'item.started':
        if (record.item?.id) starts.set(record.item.id, order);
        break;
      case 'item.completed': {
        const item = record.item;
        if (!turnActive || typeof item?.id !== 'string' || typeof item?.type !== 'string') {
          malformed = true;
          break;
        }
        let action;
        if (item.type === 'command_execution') {
          action = classifyCommand(item.command, item.exit_code, classification, item.aggregated_output);
        } else if (item.type === 'file_change') {
          if (!Array.isArray(item.changes) || !item.changes.length ||
              item.changes.some((change) => typeof change?.path !== 'string' || !change.path.trim() || change.path.includes('\0'))) {
            malformed = true;
            action = { kind: 'uncertain', summary: 'The edited file paths are unknown.' };
          } else {
            action = item.status === 'completed'
              ? classifyEdits(item.changes.map(({ path }) => path), root, classification)
              : { kind: 'uncertain', summary: 'The edit did not have a confirmed outcome.' };
          }
        } else if (!['agent_message', 'reasoning', 'todo_list', 'web_search'].includes(item.type)) {
          action = { kind: 'uncertain', summary: 'The action outcome could not be classified.' };
        }
        if (action) observations.push({ ...action, order: starts.get(item.id) ?? order, endOrder: order,
          sourceId: item.id });
        starts.delete(item.id);
        break;
      }
      case 'codex.skill_invocation':
        if (typeof record.skill === 'string' && ['explicit', 'implicit'].includes(record.invocation)) {
          observations.push({ kind: 'skill', skill: record.skill, invocation: record.invocation, order,
            sourceId: order, summary: 'A skill activation was observed.' });
        }
        break;
    }
  }
  const incomplete = malformed || !thread || turnActive || turns.length === 0;
  const status = failed ? 'failed' : incomplete ? 'incomplete' : 'completed';
  return {
    status, thread, model, ...tokenUsage(turns),
    events: observations.map((action) => normalizedEvent({ ...scope, runId, source, sessionId: thread, ...action })),
  };
}
