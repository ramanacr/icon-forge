import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { expect, test } from '@playwright/test';
import { RASTER_GOLDEN_CASES } from '../fixtures/compiler/raster-golden.js';
import { encodeProjectArchive } from '../../packages/persistence/src/project-archive.js';

/**
 * WU-20/WU-21: PNG and ICO builds compiled in a module worker with the pinned resvg WASM are byte-identical in
 * Chromium, Firefox and WebKit to the Node goldens, and `iconforge compile --check` accepts the browser output.
 */
const goldenHashes = JSON.parse(readFileSync(resolve('tests/fixtures/compiler/raster-golden-hashes.json'), 'utf8')) as
  Record<string, Record<string, { manifestSha256: string; artifacts: Record<string, string> }>>;
let outputDir: string;
let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
  outputDir = await mkdtemp(join(tmpdir(), 'iconforge-raster-golden-'));
  await build({
    stdin: { resolveDir: resolve('.'), sourcefile: 'raster-worker.ts', loader: 'ts', contents: `
      import { compileProfile } from './packages/compiler-core/src/index.ts';
      import { createResvgRasterizer } from './packages/export-raster/src/index.ts';
      import { RASTER_GOLDEN_CASES } from './tests/fixtures/compiler/raster-golden.ts';
      const hex = async (bytes) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
      const b64 = bytes => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
      self.onmessage = async () => {
        try {
          const rasterizer = await createResvgRasterizer(await fetch('/resvg.wasm').then(r => r.arrayBuffer()));
          const out = {};
          for (const [name, golden] of Object.entries(RASTER_GOLDEN_CASES)) {
            out[name] = {};
            for (const profile of golden.profiles) {
              const compiled = compileProfile(golden.project, profile, rasterizer);
              const artifacts = {};
              for (const [path, bytes] of Object.entries(compiled.artifacts)) artifacts[path] = { sha256: await hex(bytes), base64: b64(bytes) };
              out[name][profile] = { manifestSha256: await hex(compiled.manifestBytes), manifestBase64: b64(compiled.manifestBytes), artifacts };
            }
          }
          self.postMessage({ out });
        } catch (error) { self.postMessage({ error: String(error && error.stack || error) }); }
      };`, },
    outfile: join(outputDir, 'worker.mjs'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
  });
  server = createServer(async (request, response) => {
    if (request.url === '/resvg.wasm') {
      response.writeHead(200, { 'content-type': 'application/wasm' }).end(await readFile(resolve('packages/export-raster/node_modules/@resvg/resvg-wasm/index_bg.wasm')));
    } else if (request.url === '/worker.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(join(outputDir, 'worker.mjs')));
    } else response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>');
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

interface BrowserBuild { manifestSha256: string; manifestBase64: string; artifacts: Record<string, { sha256: string; base64: string }> }

async function browserBuilds(page: import('@playwright/test').Page): Promise<Record<string, Record<string, BrowserBuild>>> {
  await page.goto(baseUrl);
  return page.evaluate(() => new Promise<Record<string, Record<string, BrowserBuild>>>((resolveBuilds, reject) => {
    const worker = new Worker('/worker.js', { type: 'module' });
    worker.onmessage = event => event.data.error ? reject(new Error(event.data.error)) : resolveBuilds(event.data.out);
    worker.onerror = event => reject(new Error(event.message));
    worker.postMessage({});
  }));
}

test('WU-20/21 PNG and ICO golden builds match the pinned Node hashes in a browser worker', async ({ page }) => {
  const builds = await browserBuilds(page);
  expect(Object.keys(builds)).toEqual(Object.keys(RASTER_GOLDEN_CASES));
  for (const [name, profiles] of Object.entries(goldenHashes)) {
    for (const [profile, expected] of Object.entries(profiles)) {
      const actual = builds[name]![profile]!;
      expect(actual.manifestSha256, `${name}/${profile} manifest`).toBe(expected.manifestSha256);
      expect(Object.fromEntries(Object.entries(actual.artifacts).map(([path, artifact]) => [path, artifact.sha256])),
        `${name}/${profile} artifacts`).toEqual(expected.artifacts);
    }
  }
});

test('WU-20/21 iconforge compile --check accepts browser-produced PNG and ICO builds', async ({ page }) => {
  const builds = await browserBuilds(page);
  const work = await mkdtemp(join(tmpdir(), 'iconforge-raster-cli-'));
  try {
    const cli = join(work, 'iconforge.mjs');
    execFileSync(process.execPath, ['apps/cli/build.mjs', cli], { cwd: process.cwd() });
    for (const name of ['outline-24', 'non-square-variants']) {
      const golden = RASTER_GOLDEN_CASES[name]!;
      const archive = join(work, `${name}.iconproj`);
      await writeFile(archive, await encodeProjectArchive(golden.project));
      for (const profile of golden.profiles) {
        const browser = builds[name]![profile]!;
        const out = join(work, `${name}--${profile}`);
        await mkdir(out, { recursive: true });
        for (const [path, artifact] of Object.entries(browser.artifacts)) await writeFile(join(out, path), Buffer.from(artifact.base64, 'base64'));
        await writeFile(join(out, 'manifest.json'), Buffer.from(browser.manifestBase64, 'base64'));
        const args = [cli, 'compile', archive, '--profile', profile, '--out', out, '--check'];
        expect(() => execFileSync(process.execPath, args, { stdio: 'pipe' }), `${name}/${profile}`).not.toThrow();
        const first = Object.keys(browser.artifacts).find(path => /\.(png|ico)$/.test(path))!;
        const bytes = Buffer.from(browser.artifacts[first]!.base64, 'base64'); bytes[bytes.length - 20] = bytes[bytes.length - 20]! ^ 1;
        await writeFile(join(out, first), bytes);
        expect(() => execFileSync(process.execPath, args, { stdio: 'pipe' }), `${name}/${profile} drift`).toThrow();
      }
    }
  } finally { await rm(work, { recursive: true, force: true }); }
});
