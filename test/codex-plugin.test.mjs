import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const generator = fileURLToPath(new URL('../src/codex-plugin.mjs', import.meta.url));

function node(args, input) {
  const child = spawnSync(process.execPath, args, { encoding: 'utf8', input });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr || child.stdout);
  return child.stdout;
}

test('a generated Codex marketplace packages a portable self-report integration', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'heatmap portable plugin '));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const project = join(scratch, 'project');
  const catalog = join(project, 'catalog.json');
  const db = join(project, 'events.sqlite');
  const out = join(scratch, 'marketplace');
  mkdirSync(project);
  writeFileSync(catalog, JSON.stringify({ version: 1, project: 'documentation', root: project, documents: [] }));
  node([generator, '--out', out, '--project', project, '--catalog', catalog, '--db', db]);

  const json = (root, path) => JSON.parse(readFileSync(join(root, path), 'utf8'));
  const marketplace = json(out, '.agents/plugins/marketplace.json');
  assert.equal(marketplace.name, 'heatmap-local');
  const entry = marketplace.plugins.find(({ name }) => name === 'agent-rules-heatmap');
  assert.equal(entry?.source.path, './plugins/agent-rules-heatmap');
  const installed = join(scratch, 'installed plugin');
  cpSync(join(out, entry.source.path), installed, { recursive: true });
  assert.equal(json(installed, 'plugin.json').name, entry.name);
  assert.match(readFileSync(join(installed, 'skills/rule-report/SKILL.md'), 'utf8'), /^name: rule-report$/m);
  const { hooks } = json(installed, 'hooks/hooks.json');
  for (const event of ['UserPromptSubmit', 'SubagentStart', 'PostToolUse', 'Stop', 'SubagentStop']) {
    assert.ok(hooks[event]?.length, `missing ${event} lifecycle hook`);
  }

  const { mcpServers } = json(installed, 'mcp.json');
  const [server] = Object.values(mcpServers);
  assert.match(basename(server.command), /^node(?:\.exe)?$/i);
  assert.ok(server.args.includes('--self-report'));
  const expanded = server.args.map((arg) => arg.replaceAll('${PLUGIN_ROOT}', installed));
  assert.ok(expanded[0].startsWith(installed), 'the MCP runtime comes from the installed plugin folder');
  const input = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ].map((request) => JSON.stringify(request)).join('\n') + '\n';
  const [, listed] = node(expanded, input).trim().split(/\r?\n/).map((reply) => JSON.parse(reply));
  assert.ok(listed.result.tools.some(({ name }) => name === 'record_rule_usage'));
});

test('the packaged MCP does not expose a project map without a report token', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'heatmap private plugin '));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const catalog = join(scratch, 'catalog.json');
  const db = join(scratch, 'events.sqlite');
  const out = join(scratch, 'marketplace');
  const text = 'Private project instructions.\n';
  writeFileSync(join(scratch, 'AGENTS.md'), text);
  writeFileSync(catalog, JSON.stringify({ version: 1, project: 'documentation', root: scratch,
    documents: [{ path: 'AGENTS.md', text, sections: [{ id: 'private', start: 1, end: 1 }] }] }));
  node([generator, '--out', out, '--project', scratch, '--catalog', catalog, '--db', db]);
  const installed = join(scratch, 'installed plugin');
  cpSync(join(out, 'plugins', 'agent-rules-heatmap'), installed, { recursive: true });
  const { mcpServers } = JSON.parse(readFileSync(join(installed, 'mcp.json'), 'utf8'));
  const [server] = Object.values(mcpServers);
  const expanded = server.args.map((arg) => arg.replaceAll('${PLUGIN_ROOT}', installed));
  node([expanded[0], 'report', '--db', db, '--catalog', catalog, '--out', join(scratch, 'report.html')]);
  const input = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'map_summary', arguments: {} } },
  ].map((request) => JSON.stringify(request)).join('\n') + '\n';
  const [, listed, map] = node(expanded, input).trim().split(/\r?\n/).map((reply) => JSON.parse(reply));
  assert.ok(map.error || map.result?.isError, 'map_summary must reject calls without a report token');
  assert.ok(!JSON.stringify(map).includes(text.trim()), 'the reply must not disclose project instructions');
  assert.deepEqual(listed.result.tools.map(({ name }) => name).sort(), ['map_summary', 'record_rule_usage']);
});
