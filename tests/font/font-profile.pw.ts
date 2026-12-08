import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { build } from 'esbuild';
import { expect, test, type Page } from '@playwright/test';
import { FONT_GOLDEN_CASES } from '../fixtures/compiler/font-golden.js';
import { encodeProjectArchive } from '../../packages/persistence/src/project-archive.js';

/**
 * WU-31: font profiles compiled by the app's own compiler worker (`apps/web/src/compiler.worker.ts`, lazy font chunk,
 * hash-pinned outline and WOFF2 WASM) are byte-identical in Chromium, Firefox and WebKit to the Node goldens, the CLI's
 * `--check` accepts them, and the WOFF2 loads through `FontFace` with working codepoints and ligatures.
 */
const goldenHashes = JSON.parse(readFileSync(resolve('tests/fixtures/compiler/font-golden-hashes.json'), 'utf8')) as
  Record<string, Record<string, { manifestSha256: string; artifacts: Record<string, string> }>>;
const assets: Record<string, string> = {
  '/assets/resvg/index_bg.wasm': 'packages/export-raster/node_modules/@resvg/resvg-wasm/index_bg.wasm',
  '/assets/outline/iconforge_outline_wasm_bg.wasm': 'packages/outline-wasm/pkg/iconforge_outline_wasm_bg.wasm',
  '/assets/woff2/encoder.wasm': 'packages/export-font/node_modules/woff2-encode-wasm/dist/encoder.wasm',
};
// Font compiles run WASM encoders and FontFace decoding in one page; under the full parallel suite WebKit has been seen dropping the page
// ("Target page, context or browser has been closed"), so this file runs its tests one after another and releases what each one allocates.
test.describe.configure({ mode: 'serial' });
let outputDir: string;
let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
  outputDir = await mkdtemp(join(tmpdir(), 'iconforge-font-golden-'));
  await build({ entryPoints: [resolve('apps/web/src/compiler.worker.ts')], outfile: join(outputDir, 'worker.mjs'), bundle: true,
    format: 'esm', platform: 'browser', target: 'es2022', tsconfig: resolve('tsconfig.json') });
  server = createServer(async (request, response) => {
    const asset = assets[request.url ?? ''];
    if (asset) response.writeHead(200, { 'content-type': 'application/wasm' }).end(await readFile(resolve(asset)));
    else if (request.url === '/worker.js') response.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(join(outputDir, 'worker.mjs')));
    else response.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "script-src 'self' 'wasm-unsafe-eval'; font-src blob:; worker-src 'self'" })
      .end('<!doctype html><meta charset="utf-8">');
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

interface BrowserBuild { ok: boolean; error?: string; manifest?: string; artifacts?: Record<string, string> }

/** Compile the golden font profiles (all, or only the named cases) in one worker; artifacts come back as base64. The worker is terminated afterwards. */
async function browserBuilds(page: Page, only?: readonly string[]): Promise<Record<string, Record<string, BrowserBuild>>> {
  await page.goto(baseUrl);
  const jobs = Object.entries(FONT_GOLDEN_CASES).filter(([name]) => !only || only.includes(name))
    .flatMap(([name, golden]) => golden.profiles.map(profile => ({ name, profile, project: golden.project })));
  return page.evaluate(jobs => new Promise<Record<string, Record<string, BrowserBuild>>>((done, reject) => {
    const worker = new Worker('/worker.js', { type: 'module' });
    const b64 = (bytes: Uint8Array): string => { let text = ''; for (const byte of bytes) text += String.fromCharCode(byte); return btoa(text); };
    const out: Record<string, Record<string, BrowserBuild>> = {};
    let pending = jobs.length;
    worker.onerror = event => { worker.terminate(); reject(new Error(event.message)); };
    worker.onmessage = (event: MessageEvent) => {
      const reply = event.data as { id: number; ok: boolean; error?: string; artifacts?: Record<string, Uint8Array>; manifestBytes?: Uint8Array };
      const job = jobs[reply.id]!;
      (out[job.name] ??= {})[job.profile] = reply.ok
        ? { ok: true, manifest: b64(reply.manifestBytes!), artifacts: Object.fromEntries(Object.entries(reply.artifacts!).map(([path, bytes]) => [path, b64(bytes)])) }
        : { ok: false, error: reply.error! };
      if (--pending === 0) { worker.terminate(); done(out); }
    };
    jobs.forEach((job, id) => worker.postMessage({ id, project: job.project, profileName: job.profile, wasmUrl: '/assets/resvg/index_bg.wasm' }));
  }), jobs);
}

const sha = (base64: string): string => createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex');

test('WU-31 font golden builds from the compiler worker match the pinned Node hashes and pass iconforge compile --check', async ({ page }) => {
  test.setTimeout(120_000);
  const builds = await browserBuilds(page);
  const work = await mkdtemp(join(tmpdir(), 'iconforge-font-cli-'));
  try {
    const cli = join(work, 'iconforge.mjs');
    execFileSync(process.execPath, ['apps/cli/build.mjs', cli], { cwd: process.cwd() });
    for (const [name, profiles] of Object.entries(goldenHashes)) {
      for (const [profile, expected] of Object.entries(profiles)) {
        const actual = builds[name]![profile]!;
        expect(actual.error, `${name}/${profile}`).toBeUndefined();
        expect(sha(actual.manifest!), `${name}/${profile} manifest`).toBe(expected.manifestSha256);
        expect(Object.fromEntries(Object.entries(actual.artifacts!).map(([path, data]) => [path, sha(data)])), `${name}/${profile} artifacts`).toEqual(expected.artifacts);
      }
    }
    const golden = FONT_GOLDEN_CASES.variants!;
    const archive = join(work, 'variants.iconproj');
    await writeFile(archive, await encodeProjectArchive(golden.project));
    const out = join(work, 'variants');
    const browser = builds.variants!['web-font']!;
    for (const [path, data] of [...Object.entries(browser.artifacts!), ['manifest.json', browser.manifest!] as const]) {
      await mkdir(dirname(join(out, path)), { recursive: true });
      await writeFile(join(out, path), Buffer.from(data, 'base64'));
    }
    execFileSync(process.execPath, [cli, 'compile', archive, '--profile', 'web-font', '--out', out, '--check'], { stdio: 'pipe' });
  } finally { await rm(work, { recursive: true, force: true }); }
});

test('WU-31 compiled WOFF2 loads under CSP with working codepoints and ligatures; duotone fails without mergeLayers', async ({ page }) => {
  test.setTimeout(120_000);
  const builds = await browserBuilds(page, ['unicode-names-ordering']);
  const woff2 = builds['unicode-names-ordering']!['web-font']!.artifacts!['fonts/icons.woff2']!;
  const result = await page.evaluate(async base64 => {
    const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
    const face = new FontFace('IconForge Golden', bytes);
    await face.load();
    document.fonts.add(face);
    const canvas = document.createElement('canvas'); canvas.width = 240; canvas.height = 60;
    const context = canvas.getContext('2d')!;
    context.font = '48px "IconForge Golden"';
    const ink = (text: string): number => {
      context.clearRect(0, 0, 240, 60); context.fillText(text, 0, 48);
      const data = context.getImageData(0, 0, 240, 60).data; let count = 0;
      for (let index = 3; index < data.length; index += 4) if (data[index]! > 127) count++;
      return count;
    };
    const measured = { codepoint: ink(''), ligature: ink('coffee'), advance: context.measureText('').width, ligatureAdvance: context.measureText('coffee').width };
    document.fonts.delete(face);
    canvas.width = canvas.height = 0;
    return measured;
  }, woff2);
  expect(result.codepoint).toBeGreaterThan(200);
  expect(Math.abs(result.ligature - result.codepoint)).toBeLessThanOrEqual(result.codepoint * 0.02);
  // Advance 900/1000 em; Chromium reports canvas advances rounded to whole pixels.
  expect(Math.abs(result.advance - 48 * 0.9)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(result.ligatureAdvance - result.advance)).toBeLessThanOrEqual(0.5);

  const duotone = structuredClone(FONT_GOLDEN_CASES.duotone!.project);
  delete (duotone.exportProfiles[0]!.options as { mergeLayers?: boolean }).mergeLayers;
  const failed = await page.evaluate(project => new Promise<{ ok: boolean; error?: string; paths?: string[] }>(done => {
    const worker = new Worker('/worker.js', { type: 'module' });
    worker.onmessage = event => { worker.terminate(); done(event.data); };
    worker.postMessage({ id: 1, project, profileName: 'merged', wasmUrl: '/assets/resvg/index_bg.wasm' });
  }), duotone);
  expect(failed.ok).toBe(false);
  expect(failed.error).toContain('font.duotone-unsupported');
  expect(failed.paths).toEqual(['layers', 'layers']);
});
