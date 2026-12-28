import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const cli = join(root, 'src', 'cli.mjs');
const protocol = '2025-11-25';

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'heatmap release '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function command(executable, args, cwd = root) {
  const run = spawnSync(executable, args, { cwd, encoding: 'utf8' });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr || run.stdout);
  return run.stdout;
}

function snapshot(report) {
  const html = readFileSync(report, 'utf8');
  return JSON.parse(html.match(/<script type="application\/json" id="snapshot">([\s\S]*?)<\/script>/)[1]);
}

function displayedEvidence({ runId, caseId, status, reason, evidence }) {
  return {
    runId, caseId, status, reason,
    evidence: evidence.map(({ id, source, kind, order, time, summary, test, outcome }) =>
      ({ id, source, kind, order, time, summary, test, outcome })),
  };
}

function displayedPair({ caseId, repeat, usageDelta, left, right }) {
  return {
    caseId, repeat, usageDelta,
    left: { status: left?.status, artifactStatus: left?.artifact?.status },
    right: { status: right?.status, artifactStatus: right?.artifact?.status },
  };
}

test('MCP returns map, evidence and comparison consistent with CLI and exported HTML', { timeout: 12000 }, async (t) => {
  const out = scratch(t);
  command(process.execPath, [cli, 'demo', '--out', out]);
  const db = join(out, 'events.sqlite');
  const html = snapshot(join(out, 'report.html'));
  const expected = JSON.parse(command(process.execPath, [cli, 'summary', '--db', db, '--variant', 'A']));
  const rule = expected.sections.find(({ id }) => id === 'tdd-before');
  const compared = JSON.parse(command(process.execPath, [cli, 'compare', '--db', db, '--left', 'A', '--right', 'B']));
  const server = spawn(process.execPath, [cli, 'mcp', '--db', db], { stdio: ['pipe', 'pipe', 'pipe'] });
  const close = once(server, 'close');
  let diagnostics = '';
  server.stderr.setEncoding('utf8');
  server.stderr.on('data', (text) => { diagnostics += text; });
  const output = createInterface({ input: server.stdout });
  const messages = output[Symbol.asyncIterator]();
  const terminate = () => server.kill();
  t.signal.addEventListener('abort', terminate, { once: true });

  function send(method, params, id) {
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n');
  }
  async function request(id, method, params) {
    send(method, params, id);
    const { done, value } = await messages.next();
    assert.ok(!done, `MCP server closed before response to ${method}: ${diagnostics}`);
    const response = JSON.parse(value);
    assert.equal(response.jsonrpc, '2.0');
    assert.equal(response.id, id, `unexpected stdout reply while waiting for ${method}`);
    assert.equal(response.error, undefined);
    return response.result;
  }
  async function call(id, name, args) {
    const result = await request(id, 'tools/call', { name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content));
    return result.structuredContent;
  }

  try {
    const initialized = await request(1, 'initialize', {
      protocolVersion: protocol, capabilities: {}, clientInfo: { name: 'heatmap-test', version: '1.0.0' },
    });
    assert.equal(initialized.protocolVersion, protocol);
    assert.ok(initialized.capabilities.tools);
    send('notifications/initialized');
    const listed = await request(2, 'tools/list');
    assert.deepEqual(listed.tools.map(({ name }) => name).sort(),
      ['compare_runs', 'map_summary', 'rule_evidence']);

    const map = await call(3, 'map_summary', { variant: 'A' });
    const mcpRule = map.sections.find(({ id }) => id === 'tdd-before');
    const htmlDocument = html.documents.find(({ path, scope }) => path === 'AGENTS.md' && scope.variant === 'A');
    const htmlRule = htmlDocument.sections.find(({ id }) => id === 'tdd-before');
    assert.deepEqual(mcpRule.counts, rule.counts);
    assert.deepEqual(mcpRule.counts, htmlRule.counts);
    assert.equal(mcpRule.rate, rule.rate);
    assert.equal(mcpRule.rate, htmlRule.rate);
    const evidence = await call(4, 'rule_evidence', { id: 'tdd-before', variant: 'A' });
    assert.equal(evidence.sections.length, 1);
    assert.deepEqual(evidence.sections[0].evidence, rule.evidence);
    assert.deepEqual(evidence.sections[0].evidence.map(displayedEvidence), htmlRule.assessments.map(displayedEvidence));

    const comparison = await call(5, 'compare_runs', { left: 'A', right: 'B', suite: 'tdd-demo' });
    assert.deepEqual(comparison.totals, compared.totals);
    assert.deepEqual(comparison.pairs, compared.pairs);
    assert.deepEqual(comparison.totals, html.comparisons[0].totals);
    assert.equal(mcpRule.documentKey, htmlDocument.documentKey);
    const byBinding = await call(6, 'rule_evidence', { id: 'tdd-before', documentKey: mcpRule.documentKey });
    assert.deepEqual(byBinding.sections[0].evidence, rule.evidence);
    const bindingSummary = JSON.parse(command(process.execPath, [
      cli, 'summary', '--db', db, '--document-key', mcpRule.documentKey,
    ]));
    assert.ok(bindingSummary.sections.every(({ documentKey }) => documentKey === mcpRule.documentKey));
    assert.deepEqual(bindingSummary.sections.find(({ id }) => id === 'tdd-before').evidence, rule.evidence);
    assert.deepEqual(comparison.pairs.map(displayedPair), html.comparisons[0].pairs.map(displayedPair));
    server.stdin.end();
    assert.equal((await messages.next()).done, true, 'stdout must not contain diagnostic lines');
    assert.equal((await close)[0], 0, diagnostics);
  } finally {
    t.signal.removeEventListener('abort', terminate);
    output.close();
    server.kill();
    await close;
  }
});

test('packed npm launcher creates a report using only files in the package', (t) => {
  const out = scratch(t);
  const npm = process.env.npm_execpath ??
    (process.platform === 'win32' ? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js') : undefined);
  const packArgs = ['pack', '--json', '--ignore-scripts', '--offline',
    '--cache', join(out, 'npm-cache'), '--pack-destination', out];
  const [packed] = JSON.parse(npm ? command(process.execPath, [npm, ...packArgs]) : command('npm', packArgs));
  assert.equal(packed.name, 'agent-rules-heatmap');
  const contents = packed.files.map(({ path }) => path);
  for (const file of ['src/cli.mjs', 'demo/suite.json', 'src/report/index.html', 'src/report/style.css', 'src/report/page.js']) {
    assert.ok(contents.includes(file), `package is missing ${file}`);
  }
  const unpacked = join(out, 'unpacked');
  mkdirSync(unpacked);
  command('tar', ['-xf', join(out, packed.filename), '-C', unpacked], out);
  const project = join(unpacked, 'package');
  const manifest = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'));
  const launcher = manifest.bin['agent-rules-heatmap'];
  assert.ok(launcher);
  const demo = join(out, 'installed-demo');
  command(process.execPath, [resolve(project, launcher), 'demo', '--out', demo], out);
  const created = snapshot(join(demo, 'report.html'));
  assert.equal(created.comparisons[0].totals.completedPairs > 0, true);
  assert.equal(readFileSync(join(demo, 'events.sqlite')).subarray(0, 16).toString(), 'SQLite format 3\0');
});
