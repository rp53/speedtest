/*
 * Tiny static file server for the Task 19.2 e2e harness.
 *
 * Scoped to the completion-theme spec (its own port) so it does not collide
 * with Task 19.1's harness/server. Serves the app workspace root so the harness
 * page can load the REAL served assets under /public/app/* exactly as the
 * portal serves them (no bundler). No framework, just node:http + node:fs.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, join, normalize, resolve } from 'node:path';

// harness/ -> tests/e2e/ -> tests/ -> app/  (app workspace root)
const APP_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');
const PORT = Number(process.env.HARNESS_PORT || 18195);

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://localhost:${PORT}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/' || pathname === '') {
      pathname = '/tests/e2e/harness/completion-harness.html';
    }
    // Resolve within APP_ROOT and reject path traversal.
    const filePath = normalize(join(APP_ROOT, pathname));
    if (!filePath.startsWith(APP_ROOT)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const body = await readFile(filePath);
    const type = CONTENT_TYPES[extname(filePath)] || 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  // eslint-disable-next-line no-console
  console.log(`[completion-harness] serving ${APP_ROOT} at http://127.0.0.1:${PORT}`);
});
