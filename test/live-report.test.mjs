import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const suite = fileURLToPath(new URL('../demo/suite.json', import.meta.url));

test('view serves a private loopback map and reads new runs from SQLite', { timeout: 15000 }, async (t) => {
  const out = mkdtempSync(join(tmpdir(), 'heatmap live report '));
  const db = join(out, 'events.sqlite');

  function record(caseId) {
    const written = spawnSync(process.execPath, [cli, 'eval', '--suite', suite, '--executor', 'replay',
      '--out', out, '--case', caseId], { encoding: 'utf8', timeout: 5000 });
    assert.ifError(written.error);
    assert.equal(written.status, 0, written.stderr);
  }

  let server;
  let close;
  t.after(async () => {
    try {
      if (server?.pid) server.kill();
      await close?.catch(() => {});
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
  record('fix-total');

  server = spawn(process.execPath, [cli, 'view', '--db', db, '--no-open'], { stdio: ['ignore', 'pipe', 'pipe'] });
  close = once(server, 'close');
  let diagnostics = '';
  server.stderr.setEncoding('utf8');
  server.stderr.on('data', (chunk) => { diagnostics += chunk; });
  const output = createInterface({ input: server.stdout });
  const [address] = await Promise.race([
    once(output, 'line', { signal: t.signal }),
    close.then(([code]) => assert.fail(`view exited (${code}) before printing its URL.\n${diagnostics}`)),
  ]);
  const url = new URL(address);
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(Number(url.port) > 0);
  assert.match(url.pathname, /^\/[A-Za-z0-9_-]{16,}\/$/);

  const get = (path) => fetch(path, { redirect: 'manual', signal: AbortSignal.any([t.signal, AbortSignal.timeout(3000)]) });
  const page = await get(url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /^text\/html\b/);
  assert.match(page.headers.get('cache-control'), /\bno-store\b/);
  assert.match(await page.text(), /id="source"/);

  const outside = await get(new URL('/snapshot', url));
  assert.equal(outside.status, 404);
  await outside.text();

  async function caseIds() {
    const response = await get(new URL('snapshot', url));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/json\b/);
    assert.match(response.headers.get('cache-control'), /\bno-store\b/);
    const { runs } = await response.json();
    return [...new Set(runs.map(({ caseId }) => caseId))].sort();
  }

  assert.deepEqual(await caseIds(), ['fix-total']);
  record('fix-rounding');
  assert.deepEqual(await caseIds(), ['fix-rounding', 'fix-total']);
});
