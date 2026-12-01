import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { expect, test } from '@playwright/test';
import { GOLDEN_CASES } from '../fixtures/compiler/golden.js';
import { encodeProjectArchive } from '../../packages/persistence/src/project-archive.js';

/**
 * WU-09 / FIXTURE_CORPUS "Compiler" + "Parity": every golden project compiles to byte-identical SVG and sprite
 * artifacts and manifests in each browser engine, matching the pinned Node hashes, and the Node CLI
 * `compile --check` accepts a build produced inside the browser.
 */
const goldenHashes = JSON.parse(readFileSync(resolve('tests/fixtures/compiler/golden-hashes.json'), 'utf8')) as
  Record<string, Record<string, { manifestSha256: string; artifacts: Record<string, string> }>>;
let outputDir: string;
let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
  outputDir = await mkdtemp(join(tmpdir(), 'iconforge-golden-'));
  await build({
    stdin: { resolveDir: resolve('.'), sourcefile: 'golden-entry.ts', loader: 'ts', contents: `
      export { compileSvgProfile, compileSpriteProfile } from './packages/compiler-core/src/index.ts';
      export { GOLDEN_CASES } from './tests/fixtures/compiler/golden.ts';` },
    outfile: join(outputDir, 'golden.mjs'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
  });
  server = createServer(async (request, response) => {
    if (request.url === '/golden.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(join(outputDir, 'golden.mjs')));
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

interface BrowserBuild { manifestSha256: string; manifestBase64: string; artifacts: Record<string, { sha256: string; base64: string }> }

async function browserBuilds(page: import('@playwright/test').Page): Promise<Record<string, Record<string, BrowserBuild>>> {
  await page.goto(baseUrl);
  return page.evaluate(async () => {
    const module = await import(new URL('/golden.js', location.origin).href);
    const hex = async (bytes: Uint8Array<ArrayBuffer>): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    const b64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
    const out: Record<string, Record<string, BrowserBuild>> = {};
    for (const [name, golden] of Object.entries(module.GOLDEN_CASES as Record<string, { project: any; profiles: string[] }>)) {
      out[name] = {};
      for (const profile of golden.profiles) {
        const target = golden.project.exportProfiles.find((candidate: { name: string }) => candidate.name === profile).target;
        const compiled = target === 'sprite' ? module.compileSpriteProfile(golden.project, profile)
          : module.compileSvgProfile(golden.project, profile);
        const artifacts: BrowserBuild['artifacts'] = {};
        for (const [path, bytes] of Object.entries(compiled.artifacts as Record<string, Uint8Array>)) {
          artifacts[path] = { sha256: await hex(bytes as Uint8Array<ArrayBuffer>), base64: b64(bytes) };
        }
        out[name]![profile] = { manifestSha256: await hex(compiled.manifestBytes), manifestBase64: b64(compiled.manifestBytes), artifacts };
      }
    }
    return out;
  });
}

test('WU-09 golden SVG and sprite builds match the pinned Node hashes in the browser', async ({ page }) => {
  const builds = await browserBuilds(page);
  for (const [name, profiles] of Object.entries(goldenHashes)) {
    for (const [profile, expected] of Object.entries(profiles)) {
      const actual = builds[name]![profile]!;
      expect(actual.manifestSha256, `${name}/${profile} manifest`).toBe(expected.manifestSha256);
      expect(Object.fromEntries(Object.entries(actual.artifacts).map(([path, artifact]) => [path, artifact.sha256])),
        `${name}/${profile} artifacts`).toEqual(expected.artifacts);
    }
  }
  expect(Object.keys(builds)).toEqual(Object.keys(GOLDEN_CASES));
});

test('WU-09 iconforge compile --check accepts browser-produced builds of every golden project', async ({ page }) => {
  // Spawns the CLI twice per golden profile; Windows process start-up exceeds the 30 s default.
  test.setTimeout(180_000);
  const builds = await browserBuilds(page);
  const work = await mkdtemp(join(tmpdir(), 'iconforge-golden-cli-'));
  try {
    const cli = join(work, 'iconforge.mjs');
    execFileSync(process.execPath, ['apps/cli/build.mjs', cli], { cwd: process.cwd() });
    for (const [name, golden] of Object.entries(GOLDEN_CASES)) {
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
        // A one-byte drift in a browser artifact must be reported.
        const first = Object.keys(browser.artifacts)[0]!;
        await writeFile(join(out, first), Buffer.concat([Buffer.from(browser.artifacts[first]!.base64, 'base64'), Buffer.from(' ')]));
        expect(() => execFileSync(process.execPath, args, { stdio: 'pipe' }), `${name}/${profile} drift`).toThrow();
      }
    }
  } finally { await rm(work, { recursive: true, force: true }); }
});
