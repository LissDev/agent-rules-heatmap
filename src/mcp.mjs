import { once } from 'node:events';
import { createInterface } from 'node:readline';
import manifest from '../package.json' with { type: 'json' };
import { analyze, summarize } from './analysis.mjs';
import { selectComparison } from './comparison.mjs';
import { recordRuleUsage, reportTokenShape, selfReportTool } from './self-report.mjs';
import { openStore } from './store.mjs';

const protocols = ['2025-11-25', '2025-06-18'];
const identifier = { type: 'string', minLength: 1, maxLength: 512 };
const scope = {
  mode: { type: 'string', enum: ['eval', 'project'] },
  project: identifier,
  suite: identifier,
  variant: identifier,
  revision: identifier,
  documentKey: identifier,
};
const pageOptions = {
  limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
  offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, default: 0 },
};

const tools = [
  {
    name: 'map_summary',
    description: 'Summarize the map with optional filters. Limit and offset apply to sections.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { ...scope, ...pageOptions } },
  },
  {
    name: 'rule_evidence',
    description: 'Get evidence for one section. For an ambiguous ID, specify its path, filters, or the documentKey from the summary. Runs and self-reports are paginated separately.',
    inputSchema: { type: 'object', additionalProperties: false,
      properties: { ...scope, ...pageOptions, id: identifier, path: identifier }, required: ['id'] },
  },
  {
    name: 'compare_runs',
    description: 'Compare two variants on shared scenarios. Deltas are right minus left. Limit and offset apply to pairs.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['left', 'right'],
      properties: { project: identifier, suite: identifier, left: identifier, right: identifier, ...pageOptions } },
  },
].map((tool) => ({ ...tool, annotations: { readOnlyHint: true, openWorldHint: false } }));

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validArguments(args, { properties, required = [] }) {
  if (!isObject(args) || required.some((key) => !Object.hasOwn(args, key))) return false;
  return Object.entries(args).every(([key, value]) => Object.hasOwn(properties, key) &&
    validArgument(value, properties[key]));
}

function validArgument(value, rule) {
  if (rule.type === 'boolean') return typeof value === 'boolean';
  if (rule.type === 'integer') return Number.isSafeInteger(value) && value >= rule.minimum && value <= rule.maximum;
  if (rule.type === 'object') return validArguments(value, rule);
  if (rule.type === 'array') {
    return Array.isArray(value) && value.length >= (rule.minItems ?? 0) && value.length <= rule.maxItems &&
      value.every((item) => validArgument(item, rule.items));
  }
  return typeof value === 'string' && (!rule.enum || rule.enum.includes(value)) &&
    value.length >= (rule.minLength ?? 0) && value.length <= (rule.maxLength ?? Infinity) &&
    (!rule.pattern || new RegExp(rule.pattern).test(value));
}

function page(items, offset, limit) {
  return {
    items: items.slice(offset, offset + limit),
    page: { offset, limit, total: items.length, nextOffset: offset + limit < items.length ? offset + limit : null },
  };
}

function sectionText({ text, ...section }) {
  return { ...section, text: text.slice(0, 4096), textTruncated: text.length > 4096 };
}

function callTool(name, args, store) {
  if (name === selfReportTool.name) {
    const { error, ...result } = recordRuleUsage(store, args);
    return error ? toolError(error) : toolResult(result);
  }
  const { limit = 50, offset = 0, id, path, left, right, reportToken, ...filters } = args;
  const data = store.read();
  if (reportToken !== undefined) {
    const context = store.reportContext(reportToken);
    if (!context) return toolError('Unknown self-report token.');
    data.catalogs = data.catalogs.filter((catalog) => catalog.id === context.catalogId);
  }
  const snapshot = analyze(data, filters);
  if (name === 'compare_runs') {
    let comparison;
    try {
      comparison = selectComparison(snapshot, { left, right });
    } catch (error) {
      return toolError(error.message);
    }
    const result = page(comparison.pairs, offset, limit);
    return toolResult({ ...comparison, pairs: result.items, page: result.page,
      rules: comparison.rules.slice(0, limit), totalRules: comparison.rules.length });
  }
  const { sections, activations, pendingActivation, runs } = summarize(snapshot);
  if (name === 'map_summary') {
    const result = page(sections, offset, limit);
    return toolResult({
      sections: result.items.map(({ evidence, selfReports, ...section }) => sectionText(section)),
      page: result.page, totalRuns: runs.length, pendingActivation,
      activations: activations.slice(0, limit).map(({ runs, ...entry }) => ({
        ...entry, observedRuns: runs.length,
        explicit: runs.filter(({ types }) => types.includes('explicit')).length,
        implicit: runs.filter(({ types }) => types.includes('implicit')).length,
      })),
      totalActivations: activations.length,
    });
  }
  const selected = sections.filter((section) => section.id === id && (path === undefined || section.path === path));
  if (selected.length > 1) return toolError('This ID matches multiple sections. Narrow the filters.');
  if (!selected.length) return toolError('No section matches this ID and these filters.');
  const { evidence, selfReports, ...section } = selected[0];
  const result = page(evidence, offset, limit);
  const claims = selfReports && page(selfReports, offset, limit);
  return toolResult({
    sections: [{ ...sectionText(section), evidence: result.items, selfReports: claims?.items }],
    page: result.page, selfReportsPage: claims?.page,
  });
}

function toolResult(structuredContent) {
  return { structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] };
}

function toolError(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

export async function runMcp(db, { selfReport = false, reportingOnly = false } = {}) {
  const store = openStore(db, { readOnly: !selfReport });
  const availableTools = tools.filter(({ name }) => !reportingOnly || name === 'map_summary')
    .map((tool) => selfReport && tool.name === 'map_summary' ? {
      ...tool,
      inputSchema: {
        ...tool.inputSchema,
        properties: { ...tool.inputSchema.properties, reportToken: reportTokenShape },
        ...(reportingOnly ? { required: ['reportToken'] } : {}),
      },
    } : tool);
  if (selfReport) availableTools.push(selfReportTool);
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let state = 'new';
  async function send(id, reply) {
    if (!process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...reply }) + '\n')) {
      await once(process.stdout, 'drain');
    }
  }
  const fail = (id, code, message) => send(id, { error: { code, message } });
  try {
    for await (const line of input) {
      let request;
      try {
        request = JSON.parse(line);
      } catch {
        await fail(null, -32700, 'Parse error');
        continue;
      }
      const id = request?.id;
      if (!isObject(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string' ||
          (id !== undefined && typeof id !== 'string' && !Number.isSafeInteger(id))) {
        await fail(null, -32600, 'Invalid Request');
        continue;
      }
      const { method, params } = request;
      if (id === undefined) {
        if (method === 'notifications/initialized' && state === 'initializing') state = 'ready';
        continue;
      }
      if (method === 'ping') {
        await send(id, { result: {} });
      } else if (method === 'initialize') {
        if (state !== 'new' || typeof params?.protocolVersion !== 'string') {
          await fail(id, -32602, 'Invalid initialization parameters');
          continue;
        }
        state = 'initializing';
        const protocolVersion = protocols.includes(params.protocolVersion) ? params.protocolVersion : protocols[0];
        await send(id, { result: {
          protocolVersion, capabilities: { tools: {} }, serverInfo: { name: manifest.name, version: manifest.version },
        } });
      } else if (state !== 'ready') {
        await fail(id, -32002, 'Server not initialized');
      } else if (method === 'tools/list') {
        await send(id, { result: { tools: availableTools } });
      } else if (method === 'tools/call') {
        const tool = availableTools.find(({ name }) => name === params?.name);
        const args = params?.arguments ?? {};
        if (!tool || !validArguments(args, tool.inputSchema)) {
          await fail(id, -32602, 'Unknown tool or invalid tool arguments');
          continue;
        }
        let result;
        try {
          result = callTool(tool.name, args, store);
        } catch (error) {
          console.error(`MCP operation failed (${error.code ?? 'error'}).`);
          result = toolError('The map operation failed.');
        }
        await send(id, { result });
      } else {
        await fail(id, -32601, 'Method not found');
      }
    }
  } finally {
    input.close();
    store.close();
  }
}
