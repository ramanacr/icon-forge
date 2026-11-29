import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { expect, test } from '@playwright/test';
import { fixtureFile, PROJECT_FIXTURES } from '../fixtures/projects/corpus.js';

/** WU-08 / FIXTURE_CORPUS Project/migrations: identical outcomes, codes and canonical bytes in every engine. */
let outputDir: string;
let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
  outputDir = await mkdtemp(join(tmpdir(), 'iconforge-projects-'));
  await build({
    stdin: { resolveDir: resolve('.'), sourcefile: 'projects-entry.ts', loader: 'ts', contents: `
      export { inspectProjectJson } from './packages/project-model/src/index.ts';
      export { SYNTHETIC_MIGRATIONS, oversizedProjectText } from './tests/fixtures/projects/corpus.ts';` },
    outfile: join(outputDir, 'projects.mjs'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
  });
  server = createServer(async (request, response) => {
    if (request.url === '/projects.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(join(outputDir, 'projects.mjs')));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>');
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await new Promise<void>(done => server.close(() => done()));
  await rm(outputDir, { recursive: true, force: true });
});

test('WU-08 project and migration corpus opens identically in the browser', async ({ page }) => {
  const inputs: Record<string, { text: string | null; migrations: boolean }> = {};
  for (const [name, expected] of Object.entries(PROJECT_FIXTURES)) {
    const file = fixtureFile(name);
    inputs[name] = { text: file === null ? null : await readFile(resolve('tests/fixtures/projects', `${file}.json`), 'utf8'),
      migrations: expected.migrations === true };
  }
  await page.goto(baseUrl);
  const results = await page.evaluate(async inputs => {
    const corpus = await import(new URL('/projects.js', location.origin).href);
    const sha = async (value: string): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
    const out: Record<string, unknown> = {};
    for (const [name, input] of Object.entries(inputs)) {
      const result = corpus.inspectProjectJson(input.text ?? corpus.oversizedProjectText(),
        input.migrations ? corpus.SYNTHETIC_MIGRATIONS : []);
      if (result.outcome === 'read-write') {
        out[name] = { outcome: result.outcome, migratedFrom: result.migratedFrom, canonicalSha256: await sha(result.canonical) };
      } else if (result.outcome === 'rejected') {
        out[name] = { outcome: result.outcome, code: result.code };
      } else {
        out[name] = result;
      }
    }
    return out;
  }, inputs);
  const expected = Object.fromEntries(Object.entries(PROJECT_FIXTURES).map(([name, { migrations: _flag, ...rest }]) => [name, rest]));
  expect(results).toEqual(expected);
});
