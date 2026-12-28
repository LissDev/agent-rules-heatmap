import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { analyze } from './analysis.mjs';
import { renderReport, serializeSnapshot } from './report.mjs';
import { openStore } from './store.mjs';

function openBrowser(url) {
  const [command, ...args] = process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler']
    : process.platform === 'darwin' ? ['open'] : ['xdg-open'];
  const launcher = spawn(command, [...args, url], { detached: true, stdio: 'ignore', windowsHide: true });
  const warn = () => console.error('Could not open a browser. Open the printed address manually.');
  launcher.once('error', warn);
  launcher.once('exit', (code) => { if (code !== 0) warn(); });
  launcher.unref();
}

export async function runView(db, { noOpen = false } = {}) {
  const pagePath = `/${randomBytes(24).toString('base64url')}/`;
  const dataPath = `${pagePath}snapshot`;
  const store = openStore(db, { readOnly: true });
  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (request.headers.host !== `127.0.0.1:${server.address()?.port}` ||
        (request.url !== pagePath && request.url !== dataPath)) {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== 'GET') {
      response.writeHead(405, { Allow: 'GET' }).end();
      return;
    }
    try {
      const snapshot = analyze(store.read());
      const isPage = request.url === pagePath;
      const body = isPage ? renderReport(snapshot, { live: true }) : serializeSnapshot(snapshot);
      response.writeHead(200, {
        'Content-Type': isPage ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
      }).end(body);
    } catch (error) {
      console.error(`Could not read the map (${error.code ?? 'snapshot error'}).`);
      response.writeHead(503).end();
    }
  });
  const stop = () => server.close();
  try {
    const listening = once(server, 'listening');
    server.listen(0, '127.0.0.1');
    await listening;
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const closed = once(server, 'close');
    const url = `http://127.0.0.1:${server.address().port}${pagePath}`;
    console.log(url);
    if (!noOpen) openBrowser(url);
    await closed;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    if (server.listening) server.close();
    store.close();
  }
}
