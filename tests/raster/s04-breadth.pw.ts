import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { expect, test } from '@playwright/test';

const NS = 'xmlns="http://www.w3.org/2000/svg"';
interface Fixture { name: string; svg: string; sizes: number[]; alpha?: 'empty' | 'opaque'; hairline?: boolean }
const fixtures: Fixture[] = [
  { name: 'caps-and-joins', sizes: [16, 96], svg: `<svg ${NS} viewBox="0 0 24 24" fill="none" stroke="#1d3557" stroke-width="3"><path d="M3 5H11" stroke-linecap="butt"/><path d="M3 10H11" stroke-linecap="round"/><path d="M3 15H11" stroke-linecap="square"/><path d="M14 4L18 10L22 4" stroke-linejoin="miter"/><path d="M14 11L18 17L22 11" stroke-linejoin="round"/><path d="M14 18L18 23L22 18" stroke-linejoin="bevel"/></svg>` },
  { name: 'hairline-half-pixel', hairline: true, sizes: [16, 32], svg: `<svg ${NS} viewBox="0 0 16 16" fill="none" stroke="#000" stroke-width="1"><path d="M1.5 3.5H14.5M3.5 6V14M8 8L14 14"/></svg>` },
  { name: 'nested-transforms-opacity', sizes: [24, 128], svg: `<svg ${NS} viewBox="0 0 24 24"><g transform="translate(12 12) rotate(30) scale(1.2 0.8)" opacity="0.8"><g transform="translate(-6 -6)"><rect width="12" height="12" rx="2" fill="#e63946"/></g></g></svg>` },
  { name: 'evenodd-star-compound', sizes: [48, 256], svg: `<svg ${NS} viewBox="0 0 24 24"><path fill="#457b9d" fill-rule="evenodd" d="M12 2L15 9H22L16.500 13.500L18.500 21L12 16.500L5.500 21L7.500 13.500L2 9H9Z M12 8L13 11H16L13.500 12.800L14.500 16L12 14L9.500 16L10.500 12.800L8 11H11Z"/></svg>` },
  { name: 'non-square-viewbox', sizes: [16, 100], svg: `<svg ${NS} viewBox="0 0 24 16"><rect x="1" y="1" width="22" height="14" rx="3" fill="#2a9d8f"/><circle cx="12" cy="8" r="4" fill="#fff"/></svg>` },
  { name: 'offset-origin-viewbox', sizes: [32, 64], svg: `<svg ${NS} viewBox="-4 -4 32 32"><circle cx="12" cy="12" r="14" fill="#f4a261"/><circle cx="12" cy="12" r="6" fill="#264653"/></svg>` },
  { name: 'dashed-stroke', sizes: [48, 200], svg: `<svg ${NS} viewBox="0 0 24 24" fill="none" stroke="#6a4c93" stroke-width="2" stroke-dasharray="3 2" stroke-linecap="round"><circle cx="12" cy="12" r="8"/></svg>` },
  { name: 'tiny-and-huge-coordinates', sizes: [16, 64], svg: `<svg ${NS} viewBox="0 0 24 24"><path d="M10 10h0.1v0.1h-0.1Z" fill="#000"/><rect x="-100000" y="-100000" width="100020" height="100028" fill="#8ecae6"/></svg>` },
  { name: 'empty-icon', sizes: [16, 512], alpha: 'empty', svg: `<svg ${NS} viewBox="0 0 24 24"></svg>` },
  { name: 'translucent-layers', sizes: [32, 128], svg: `<svg ${NS} viewBox="0 0 24 24"><rect x="2" y="2" width="12" height="12" fill="#ffffff" fill-opacity="0.5"/><rect x="8" y="8" width="14" height="14" fill="#000" fill-opacity="0.3" stroke="#d00" stroke-opacity="0.5" stroke-width="2"/></svg>` },
  { name: 'curves-and-arcs', sizes: [48, 512], svg: `<svg ${NS} viewBox="0 0 24 24" fill="none" stroke="#023047" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 20C3 8 12 4 21 4"/><path d="M4 12Q12 22 20 12"/><path d="M6 6A6 4 30 1 1 14 10"/></svg>` },
  { name: 'miter-limit-spike', sizes: [64, 128], svg: `<svg ${NS} viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-miterlimit="4"><path d="M2 12L22 11"/><path d="M3 20L12 4L21 20"/><path d="M4 22L20 21.500L4 21Z" stroke-miterlimit="1"/></svg>` },
  { name: 'currentcolor-inherited', sizes: [24, 96], svg: `<svg ${NS} viewBox="0 0 24 24" color="#336699"><rect x="3" y="3" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4" fill="currentColor"/></svg>` },
  { name: 'full-bleed-opaque', sizes: [16, 512], alpha: 'opaque', svg: `<svg ${NS} viewBox="0 0 24 24"><rect width="24" height="24" fill="#ffd166"/></svg>` },
];
const goldenFile = resolve('tests/raster/s04-breadth.golden.json');
const update = process.env.ICONFORGE_UPDATE_GOLDENS === '1';
const wasmPath = resolve('packages/export-raster/node_modules/@resvg/resvg-wasm/index_bg.wasm');
// Supersampled native-renderer reference: Canvas drawImage is inaccurate at edges, so the reference is drawn at SS x and box-filtered.
const SS = 8;
// Fidelity of resvg against the supersampled native render, as alpha-coverage IoU = sum(min)/sum(max).
// resvg (tiny-skia) AA is coarser than exact coverage on thin strokes: measured 0.945-0.99 at <=64 px, >=0.982 at >=96 px.
const IOU_SMALL = 0.94; // sizes < 96 px
const IOU_LARGE = 0.98; // sizes >= 96 px
// Known resvg limitation (recorded, not hidden): a stroke of exactly <= 1 device pixel is drawn without AA on diagonals.
const IOU_HAIRLINE_FLOOR = 0.85;
const GROSS_FRACTION = 0.005; // pixels differing by > 96/255 in alpha; measured max 0.26% (dashed round caps at 48 px), same as resvg vs its own 8x render
let outputDir: string;
let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
  outputDir = await mkdtemp(join(tmpdir(), 'iconforge-s04b-'));
  await writeFile(join(outputDir, 'package.json'), '{"type":"module"}');
  await build({ entryPoints: { worker: resolve('packages/export-raster/src/worker-spike.ts'), raster: resolve('packages/export-raster/src/index.ts') },
    outdir: outputDir, bundle: true, format: 'esm', platform: 'browser', target: 'es2022' });
  server = createServer(async (request, response) => {
    if (request.url === '/resvg.wasm') response.writeHead(200, { 'content-type': 'application/wasm' }).end(await readFile(wasmPath));
    else if (request.url === '/worker.js') response.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(join(outputDir, 'worker.js')));
    else response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>');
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

test('S-04 breadth corpus: pinned PNG hashes in Node and the worker, alpha semantics, supersampled reference agreement', async ({ page }, info) => {
  const raster = await import(pathToFileURL(join(outputDir, 'raster.js')).href);
  await raster.initializeRasterizer(await readFile(wasmPath));
  const nodeResults = fixtures.map(f => f.sizes.map(size => ({ size, ...raster.renderSvgToPng(f.svg, size) })));
  const hashes: Record<string, string> = {};
  fixtures.forEach((f, i) => nodeResults[i]!.forEach(r => { hashes[`${f.name}@${r.size}`] = createHash('sha256').update(r.png).digest('hex'); }));
  if (update) { await writeFile(goldenFile, JSON.stringify(hashes, null, 2) + '\n'); return; }
  expect(hashes).toEqual(JSON.parse(await readFile(goldenFile, 'utf8')));

  await page.goto(baseUrl);
  const measured: string[] = [];
  for (const [index, fixture] of fixtures.entries()) {
    const browser = await page.evaluate(async ({ svg, sizes, heights, ss }) => {
      const worker = await new Promise<any>((resolvePromise, reject) => {
        const w = new Worker('/worker.js', { type: 'module' });
        w.onmessage = event => { w.terminate(); resolvePromise(event.data); };
        w.onerror = event => { w.terminate(); reject(new Error(event.message)); };
        w.postMessage({ svg, sizes });
      });
      if (worker.error) return worker;
      const references: Record<number, number[]> = {};
      for (const [k, item] of worker.results.entries()) {
        // Dimensions of the reference come from the resvg output (width fixed, height rounded by resvg).
        const img = new Image();
        const probe = svg.match(/viewBox="([^"]+)"/)![1]!.split(/\s+/).map(Number);
        const width = item.size, height = heights[k]!;
        // resvg stretches the viewBox to its rounded-up integer output size; the reference does the same.
        const sized = svg.replace('<svg ', `<svg width="${width * ss}" height="${height * ss}" preserveAspectRatio="none" `);
        await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error('image load')); img.src = URL.createObjectURL(new Blob([sized], { type: 'image/svg+xml' })); });
        const canvas = document.createElement('canvas');
        canvas.width = width * ss; canvas.height = height * ss;
        const context = canvas.getContext('2d')!;
        context.drawImage(img, 0, 0);
        const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
        const alpha: number[] = [];
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
          let sum = 0;
          for (let dy = 0; dy < ss; dy++) for (let dx = 0; dx < ss; dx++) sum += data[(((y * ss + dy) * canvas.width) + x * ss + dx) * 4 + 3]!;
          alpha.push(sum / (ss * ss));
        }
        references[item.size] = alpha;
      }
      return { ...worker, references };
    }, { svg: fixture.svg, sizes: fixture.sizes, heights: nodeResults[index]!.map(r => r.height), ss: SS });
    expect(browser.error, fixture.name).toBeUndefined();
    for (const [k, item] of browser.results.entries()) {
      const node = nodeResults[index]![k]!;
      const label = `${fixture.name}@${item.size}`;
      expect(createHash('sha256').update(Uint8Array.from(item.png)).digest('hex'), `${label} worker vs Node`).toBe(hashes[label]);
      const alphaOf = (i: number) => node.pixels[i * 4 + 3]!;
      const count = node.width * node.height;
      const expectedAlpha = fixture.alpha === 'empty' ? 0 : fixture.alpha === 'opaque' ? 255 : undefined;
      if (expectedAlpha !== undefined) {
        let wrong = 0;
        for (let i = 0; i < count; i++) if (alphaOf(i) !== expectedAlpha) wrong++;
        expect(wrong, `${label} alpha must be ${expectedAlpha} everywhere`).toBe(0);
      }
      const reference: number[] = browser.references[item.size];
      expect(reference.length, label).toBe(count);
      let sum = 0, gross = 0, minSum = 0, maxSum = 0;
      for (let i = 0; i < count; i++) {
        const a = alphaOf(i), b = reference[i]!, d = Math.abs(a - b);
        sum += d; minSum += Math.min(a, b); maxSum += Math.max(a, b); if (d > 96) gross++;
      }
      const iou = maxSum === 0 ? 1 : minSum / maxSum;
      measured.push(`${label} mean=${(sum / count).toFixed(3)} iou=${iou.toFixed(4)} gross=${gross}`);
      const gate = fixture.hairline && item.size <= 16 ? IOU_HAIRLINE_FLOOR : item.size >= 96 ? IOU_LARGE : IOU_SMALL;
      expect(iou, `${label} alpha IoU`).toBeGreaterThanOrEqual(gate);
      expect(gross / count, `${label} gross alpha pixels`).toBeLessThanOrEqual(GROSS_FRACTION);
      if (fixture.hairline && item.size === 16) {
        // Characterization: the diagonal hairline is aliased (alpha only 0 or 255 along it) in resvg; a resvg bump that fixes this will flag here.
        let partial = 0;
        for (let d = 8; d < 14; d++) if (alphaOf(d * node.width + d) !== 255) partial++;
        expect(partial, 'hairline diagonal pixels not fully opaque').toBe(0);
      }
    }
  }
  console.log(`[${info.project.name}]\n${measured.join('\n')}`);
});
