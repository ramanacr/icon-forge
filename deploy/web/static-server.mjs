// Dependency-free static server applying deploy/web/headers.mjs; the Node stand-in for nginx in tests and local runs.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { MIME, headersFor } from './headers.mjs';

/**
 * Maps a decoded URL pathname onto a file under `root`; null when it escapes (separator-aware, so it holds on Windows).
 * @param {string} root
 * @param {string} decodedPathname
 */
export function resolveWithin(root, decodedPathname) {
  const base = resolve(root);
  const target = resolve(base, `.${decodedPathname === '/' ? '/index.html' : decodedPathname}`);
  return target.startsWith(`${base}${sep}`) ? target : null;
}

/**
 * @param {string} root build output directory (dist/web/browser)
 * @param {{ upgradeInsecureRequests?: boolean, crossOriginOpenerPolicy?: boolean }} [options] plain-HTTP loopback servers cannot honour upgrade-insecure-requests
 */
export function createStaticServer(root, options = {}) {
  const base = resolve(root);
  return createServer(async (request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    if (pathname === '/healthz') {
      response.writeHead(200, { ...headersFor(pathname, MIME['.txt'], options), 'Cache-Control': 'no-store' }).end('ok\n');
      return;
    }
    let decoded;
    try { decoded = decodeURIComponent(pathname); } catch { response.writeHead(400).end(); return; }
    const target = resolveWithin(base, decoded);
    if (!target) { response.writeHead(404).end(); return; }
    try {
      const content = await readFile(target);
      response.writeHead(200, headersFor(decoded, MIME[extname(target)] ?? 'application/octet-stream', options)).end(content);
    } catch { response.writeHead(404, headersFor(decoded, MIME['.txt'], options)).end('not found\n'); }
  });
}
