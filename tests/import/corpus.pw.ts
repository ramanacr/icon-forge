import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { build } from 'esbuild';
import { expect, test } from '@playwright/test';
import { serializeIconSvg } from '@iconforge/export-svg';
import type { IconV1, ProjectV1, SceneNodeV1 } from '@iconforge/project-model';
import { canonicalizeSvgAst } from '../../packages/import-svg/src/canonicalize.js';
import { parseSvgAst } from '../../packages/import-svg/src/safe-ast.js';
import { PaperGeometryEngine } from '../../packages/geometry-paper/src/index.js';
import { generatedRejects, importFixtureSource, REJECT_IMPORT_FIXTURES, VALID_IMPORT_FIXTURES } from '../fixtures/import/corpus.js';

/** WU-10/WU-12: the committed import corpus (clip fixtures exercise the lazily loaded Paper.js chunk) through the real module worker in every engine, under a strict CSP. */
/** Test bundles name the worker like the production bundler does (`worker-<8 chars>.js`) so the named Trusted Types allowlist applies unchanged. */
const WORKER_FILE = 'worker-TEST0001.js';
const workerNamePlugin = {
  name: 'worker-name',
  setup(builder: import('esbuild').PluginBuild) {
    builder.onLoad({ filter: /import-svg[\\/]src[\\/]browser\.ts$/ }, async args => ({
      contents: (await readFile(args.path, 'utf8')).replace("'./worker.js'", `'./${WORKER_FILE}'`), loader: 'ts', resolveDir: dirname(args.path) }));
  },
};

let outputDir: string;
let server: Server;
let baseUrl: string;
const ICON_ID = '0198e09b-a810-7000-8000-000000000001';
const PROVENANCE_ID = '0198e09b-a810-7000-8000-000000000002';

test.beforeAll(async () => {
  outputDir = await mkdtemp(join(tmpdir(), 'iconforge-import-corpus-'));
  await build({ entryPoints: { 'worker-TEST0001': resolve('packages/import-svg/src/worker.ts'), browser: resolve('packages/import-svg/src/browser.ts') },
    outdir: outputDir, bundle: true, splitting: true, plugins: [workerNamePlugin], format: 'esm', platform: 'browser', target: 'es2022' });
  server = createServer(async (request, response) => {
    const name = (request.url ?? '/').slice(1);
    if (!/^[\w-]+\.js$/.test(name)) {
      response.writeHead(200, { 'content-type': 'text/html',
        'content-security-policy': "default-src 'self'; script-src 'self'; worker-src 'self'; img-src blob:; object-src 'none'" })
        .end('<!doctype html>');
      return;
    }
    try { response.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(join(outputDir, name))); }
    catch { response.writeHead(404).end(); }
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
  await rm(outputDir, { recursive: true, force: true });
});

function normalizeIds(icon: IconV1): IconV1 {
  let index = 0;
  const walk = (node: SceneNodeV1): SceneNodeV1 => ({ ...node, id: `node-${index++}`,
    ...(node.type === 'group' ? { children: node.children.map(walk) } : {}) } as SceneNodeV1);
  return { ...icon, nodes: icon.nodes.map(walk) };
}

function nodeResult(source: string): ReturnType<typeof canonicalizeSvgAst> {
  let index = 0;
  return canonicalizeSvgAst(parseSvgAst(source), { iconId: ICON_ID, provenanceId: PROVENANCE_ID, name: 'fixture',
    geometry: new PaperGeometryEngine(), nextNodeId: () => `0198e09b-a810-7000-8000-${(++index).toString(16).padStart(12, '0')}` });
}

function exportSvg(icon: IconV1): string {
  const plain = { ...icon, provenanceIds: [] };
  const project: ProjectV1 = { schemaVersion: '1.0', id: '0198e09b-a810-7000-8000-000000000003', name: 'fixtures', revision: 1,
    designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 0, right: 0, bottom: 0, left: 0 }, style: 'filled',
      stroke: { width: 2, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 0, defaultPaintToken: 'currentColor',
      naming: { pattern: 'kebab', reserved: [] }, severities: {} },
    tokens: [], components: [], provenance: [], exportProfiles: [], icons: [plain] };
  return serializeIconSvg(project, plain, { precision: 3, sizeAttrs: false, paintMode: 'currentColor', metadata: false });
}

type Outcome = { ok: true; icon: IconV1; diagnostics: Array<{ code: string }>; originalIntact: boolean }
  | { ok: false; error: string; line?: number; column?: number; name: string; originalIntact: boolean };

test('WU-10 import corpus: valid fixtures match Node output and raster silhouette; rejects carry codes and positions', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(baseUrl);
  const inputs = [...VALID_IMPORT_FIXTURES.map(fixture => importFixtureSource('valid', fixture.file)),
    ...REJECT_IMPORT_FIXTURES.map(fixture => importFixtureSource('reject', fixture.file)),
    ...generatedRejects().map(fixture => fixture.source)];
  const outcomes = await page.evaluate(async ({ inputs, ICON_ID, PROVENANCE_ID }) => {
    const url = '/browser.js';
    const { prepareSvgImportInWorker } = await import(url) as { prepareSvgImportInWorker(bytes: Uint8Array,
      options: { iconId: string; provenanceId: string; name: string }): Promise<{ icon: unknown; diagnostics: unknown[] }> };
    const results: unknown[] = [];
    for (const source of inputs) {
      const bytes = new TextEncoder().encode(source);
      const copy = bytes.slice();
      try {
        const prepared = await prepareSvgImportInWorker(bytes, { iconId: ICON_ID, provenanceId: PROVENANCE_ID, name: 'fixture' });
        results.push({ ok: true, icon: prepared.icon, diagnostics: prepared.diagnostics,
          originalIntact: bytes.every((byte, index) => byte === copy[index]) });
      } catch (error) {
        const failure = error as Error & { line?: number; column?: number };
        results.push({ ok: false, error: failure.message, line: failure.line, column: failure.column, name: failure.name,
          originalIntact: bytes.every((byte, index) => byte === copy[index]) });
      }
    }
    return results;
  }, { inputs, ICON_ID, PROVENANCE_ID }) as Outcome[];

  const valid = outcomes.slice(0, VALID_IMPORT_FIXTURES.length);
  const exported: Array<{ source: string; output: string }> = [];
  for (const [index, fixture] of VALID_IMPORT_FIXTURES.entries()) {
    const outcome = valid[index]!;
    expect(outcome, fixture.file).toMatchObject({ ok: true, originalIntact: true });
    if (!outcome.ok) continue;
    const expected = nodeResult(importFixtureSource('valid', fixture.file));
    expect(outcome.diagnostics.map(diagnostic => diagnostic.code), fixture.file).toEqual(fixture.diagnostics);
    expect(normalizeIds(outcome.icon), fixture.file).toEqual(normalizeIds(expected.icon));
    exported.push({ source: importFixtureSource('valid', fixture.file), output: exportSvg(outcome.icon) });
  }
  const rejects = outcomes.slice(VALID_IMPORT_FIXTURES.length, VALID_IMPORT_FIXTURES.length + REJECT_IMPORT_FIXTURES.length);
  for (const [index, fixture] of REJECT_IMPORT_FIXTURES.entries()) {
    expect(rejects[index], fixture.file).toEqual({ ok: false, error: fixture.error, line: fixture.line, column: fixture.column,
      name: 'ImportError', originalIntact: true });
  }
  const generated = outcomes.slice(VALID_IMPORT_FIXTURES.length + REJECT_IMPORT_FIXTURES.length);
  for (const [index, fixture] of generatedRejects().entries()) {
    expect(generated[index], fixture.name).toMatchObject({ ok: false, error: fixture.error, originalIntact: true });
  }

  const scores = await page.evaluate(async pairs => {
    const pixels = async (svg: string): Promise<Uint8ClampedArray> => {
      // Render at the 768 px measurement size intrinsically: WebKit rasterizes multi-child clip paths as a
      // mask at the image's intrinsic size, which at 24 px turns curved clip edges into ~1 % IoU noise.
      const root = /<svg\b[^>]*>/.exec(svg)![0];
      const sized = svg.replace(root, root.replace(/\s(?:width|height)="[^"]*"/g, '').replace('<svg', '<svg width="768" height="768"'));
      const url = URL.createObjectURL(new Blob([sized], { type: 'image/svg+xml' }));
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 768;
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0, 768, 768);
        return context.getImageData(0, 0, 768, 768).data;
      } finally { URL.revokeObjectURL(url); }
    };
    const results: number[] = [];
    for (const { source, output } of pairs) {
      const a = await pixels(source);
      const b = await pixels(output);
      let intersection = 0;
      let union = 0;
      for (let index = 3; index < a.length; index += 4) {
        const left = a[index]! >= 128;
        const right = b[index]! >= 128;
        if (left && right) intersection++;
        if (left || right) union++;
      }
      results.push(union ? intersection / union : 1);
    }
    return results;
  }, exported);
  console.info(`WU-10 import corpus minimum raster IoU: ${Math.min(...scores).toFixed(5)}`);
  for (const [index, score] of scores.entries()) {
    expect(score, VALID_IMPORT_FIXTURES[index]!.file).toBeGreaterThanOrEqual(0.995);
  }
});

test('WU-10 import corpus: parse-time exhaustion is bounded by the worker timeout', async ({ page }) => {
  await page.goto(baseUrl);
  const result = await page.evaluate(async () => {
    const url = '/browser.js';
    const { parseSvgInWorker } = await import(url) as { parseSvgInWorker(source: string, options?: { timeoutMs?: number }): Promise<unknown> };
    const source = `<svg xmlns="http://www.w3.org/2000/svg">${`<path d="${'M0 0 '.repeat(33_000)}"/>`.repeat(12)}</svg>`;
    try { await parseSvgInWorker(source, { timeoutMs: 1 }); return 'accepted'; }
    catch (error) { return (error as Error).message; }
  });
  expect(result).toBe('import.timeout');
});
