import { expect, test, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { WasmOutlineEngine } from '../../packages/outline/src/index.js';
import { BUDGET, gate } from '../performance/budgets.js';

type Pt = [number, number];
type Seg = { k: 'L'; to: Pt } | { k: 'Q'; c: Pt; to: Pt } | { k: 'C'; c1: Pt; c2: Pt; to: Pt };
type FixturePath = { start: Pt; segments: Seg[]; closed: boolean };
type Drawing = { paths?: FixturePath[]; fills?: FixturePath[] | undefined; fillRule?: 'nonzero' | 'evenodd';
  stroke?: { width: number; cap: CanvasLineCap; join: CanvasLineJoin; miterLimit: number } };

/**
 * Raster IoU at 96 px (24-unit viewBox) between the filled outline and the browser's own rendering of
 * the source drawing. Both are rasterized by the same browser at 32x32 supersampling and box-filtered
 * to 96 px; a pixel is covered when its coverage exceeds 50%. A single 96 px Canvas stroke is not used
 * as the reference: Skia-class strokers place curve offsets only within about a quarter device pixel,
 * which alone differs from the exact stroke by about 0.98 IoU (docs/S03_CURVE_DIAGNOSIS.md).
 */
async function rasterIoU(page: Page, outline: FixturePath[] | null, drawing: Drawing): Promise<number> {
  return page.evaluate(({ outline, drawing }) => {
    const K = 32; const SIZE = 96;
    const context = () => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = SIZE * K;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!; ctx.scale(SIZE / 24 * K, SIZE / 24 * K); return ctx; };
    const trace = (ctx: CanvasRenderingContext2D, paths: typeof outline & object, close: boolean) => {
      ctx.beginPath();
      for (const path of paths) {
        ctx.moveTo(...path.start);
        for (const segment of path.segments) {
          if (segment.k === 'L') ctx.lineTo(...segment.to);
          else if (segment.k === 'Q') ctx.quadraticCurveTo(...segment.c, ...segment.to);
          else ctx.bezierCurveTo(...segment.c1, ...segment.c2, ...segment.to);
        }
        if (close || path.closed) ctx.closePath();
      }
    };
    const mask = (ctx: CanvasRenderingContext2D) => {
      const data = ctx.getImageData(0, 0, SIZE * K, SIZE * K).data; const covered = new Uint8Array(SIZE * SIZE);
      for (let py = 0; py < SIZE; py++) for (let px = 0; px < SIZE; px++) {
        let sum = 0;
        for (let y = 0; y < K; y++) for (let x = 0; x < K; x++) sum += data[((py * K + y) * SIZE * K + px * K + x) * 4 + 3]!;
        covered[py * SIZE + px] = sum > 127.5 * K * K ? 1 : 0;
      }
      return covered;
    };
    const actual = context(); trace(actual, outline ?? [], true); actual.fill();
    const expected = context();
    if (drawing.fills) { trace(expected, drawing.fills, true); expected.fill(drawing.fillRule ?? 'nonzero'); }
    if (drawing.stroke && drawing.paths) {
      const { width, cap, join, miterLimit } = drawing.stroke;
      expected.lineWidth = width; expected.lineCap = cap; expected.lineJoin = join; expected.miterLimit = miterLimit;
      const stroked = drawing.paths.filter(path => {
        // Zero-length subpath with round caps: Canvas engines disagree (WebKit paints nothing), so the
        // reference is the specified result, a filled disc of the stroke radius (SVG 2 / Canvas spec).
        const zeroLength = path.segments.every(segment => segment.to[0] === path.start[0] && segment.to[1] === path.start[1]);
        if (!zeroLength || cap !== 'round') return true;
        const disc = new Path2D(); disc.arc(path.start[0], path.start[1], width / 2, 0, Math.PI * 2);
        expected.fill(disc);
        return false;
      });
      trace(expected, stroked, false); expected.stroke();
    }
    const x = mask(actual); const y = mask(expected);
    let intersection = 0; let union = 0;
    for (let index = 0; index < x.length; index++) {
      if (x[index] && y[index]) intersection++;
      if (x[index] || y[index]) union++;
    }
    return intersection / union;
  }, { outline, drawing });
}

const loadEngine = () => WasmOutlineEngine.create(readFileSync(resolve('packages/outline-wasm/pkg/iconforge_outline_wasm_bg.wasm')));

test('S-03 outline WASM matches Node in browser under CSP', async ({ page }) => {
  const wasm = readFileSync(resolve('packages/outline-wasm/pkg/iconforge_outline_wasm_bg.wasm'));
  const path = [{ start: [2, 4] as [number, number], segments: [{ k: 'L' as const, to: [22, 4] as [number, number] }], closed: false }];
  const stroke = { width: 4, cap: 'round' as const, join: 'round' as const, miterLimit: 4 };
  const node = (await WasmOutlineEngine.create(wasm)).outline(path, stroke);
  const bundle = await build({ entryPoints: [resolve('packages/outline/src/index.ts')], bundle: true,
    write: false, minify: true, format: 'esm', platform: 'browser', target: 'es2022' });
  expect(gzipSync(wasm).length + gzipSync(bundle.outputFiles[0]!.contents).length).toBeLessThanOrEqual(250 * 1024);
  await page.goto('about:blank');
  await page.setContent('<meta http-equiv="Content-Security-Policy" content="script-src blob: \'wasm-unsafe-eval\'">');
  const browser = await page.evaluate(async ({ code, wasm, path, stroke }) => {
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    try {
      const adapter = await import(url) as { WasmOutlineEngine: { create(source: Uint8Array): Promise<{
        outline(paths: typeof path, settings: typeof stroke): unknown }> } };
      return (await adapter.WasmOutlineEngine.create(Uint8Array.from(wasm))).outline(path, stroke);
    } finally { URL.revokeObjectURL(url); }
  }, { code: bundle.outputFiles[0]!.text, wasm: Array.from(wasm), path, stroke });
  expect(browser).toEqual(node);
  expect(node.path).not.toBeNull();
});

test('@perf S-03 typical icon outlining stays below 15 ms p95 in Chromium', async ({ page }) => {
  const wasm = readFileSync(resolve('packages/outline-wasm/pkg/iconforge_outline_wasm_bg.wasm'));
  const bundle = await build({ entryPoints: [resolve('packages/outline/src/index.ts')], bundle: true,
    write: false, minify: true, format: 'esm', platform: 'browser', target: 'es2022' });
  await page.goto('about:blank');
  const p95 = await page.evaluate(async ({ code, wasm }) => {
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    try {
      const adapter = await import(url) as { WasmOutlineEngine: { create(source: Uint8Array): Promise<{
        outline(paths: unknown[], settings: unknown): unknown }> } };
      const engine = await adapter.WasmOutlineEngine.create(Uint8Array.from(wasm));
      const path = [{ start: [3, 19], segments: [
        { k: 'L', to: [12, 5] }, { k: 'C', c1: [16, 5], c2: [20, 11], to: [21, 19] },
      ], closed: false }];
      const style = { width: 2, cap: 'round', join: 'round', miterLimit: 4 };
      engine.outline(path, style);
      const times = [];
      for (let index = 0; index < 100; index++) {
        const start = performance.now();
        engine.outline(path, style);
        times.push(performance.now() - start);
      }
      times.sort((a, b) => a - b);
      return times[94];
    } finally { URL.revokeObjectURL(url); }
  }, { code: bundle.outputFiles[0]!.text, wasm: Array.from(wasm) });
  expect(p95).toBeLessThanOrEqual(gate(BUDGET.outlineMs));
});

test('S-03 outlined caps and joins match Canvas stroke raster at 96 px', async ({ page }) => {
  const engine = await loadEngine();
  const paths: FixturePath[] = [{ start: [3, 19], segments: [{ k: 'L', to: [12, 5] }, { k: 'L', to: [21, 19] }], closed: false }];
  for (const cap of ['butt', 'round', 'square'] as const) {
    for (const join of ['miter', 'round', 'bevel'] as const) {
      const stroke = { width: 2, cap, join, miterLimit: 4 };
      const result = engine.outline(paths, stroke);
      expect(result.diagnostics).toEqual([]);
      expect(await rasterIoU(page, result.path as FixturePath[], { paths, stroke }), `${cap}/${join}`).toBeGreaterThanOrEqual(0.995);
    }
  }
});

test('S-03 quadratic, cubic, cusp and tiny-segment outlines match Canvas curves at 96 px', async ({ page }) => {
  const engine = await loadEngine();
  const fixtures: Array<{ name: string; paths: FixturePath[]; cap?: CanvasLineCap; join?: CanvasLineJoin }> = [
    { name: 'quadratic arch', paths: [{ start: [3, 18], segments: [{ k: 'Q', c: [12, 1], to: [21, 18] }], closed: false }] },
    { name: 'cubic inflection', paths: [{ start: [3, 16], segments: [{ k: 'C', c1: [4, 1], c2: [20, 23], to: [21, 7] }], closed: false }] },
    // B'(0.5) = 0: a true cusp; round caps/joins make the exact stroke the curve's distance-1 neighbourhood.
    { name: 'cubic cusp', paths: [{ start: [4, 18], segments: [{ k: 'C', c1: [20, 4], c2: [4, 4], to: [20, 18] }], closed: false }] },
    { name: 'wide closed curve', paths: [{ start: [6, 12], segments: [
      { k: 'C', c1: [6, 4], c2: [18, 4], to: [18, 12] }, { k: 'Q', c: [12, 22], to: [6, 12] },
    ], closed: true }], cap: 'butt', join: 'miter' },
    { name: 'tiny segments', paths: [{ start: [3, 12], segments: [
      { k: 'L', to: [11.99, 12] }, { k: 'L', to: [12, 12.005] }, { k: 'L', to: [12.004, 12.004] },
      ...Array.from({ length: 80 }, (_, index): Seg => {
        const angle = Math.PI * (index + 1) / 80;
        return { k: 'L', to: [12.004 + 4.5 - 4.5 * Math.cos(angle), 12.004 - 6 * Math.sin(angle)] };
      }),
    ], closed: false }] },
  ];
  for (const fixture of fixtures) {
    const stroke = { width: 2, cap: fixture.cap ?? 'round', join: fixture.join ?? 'round', miterLimit: 4 };
    const result = engine.outline(fixture.paths, stroke);
    // The stroker can leave sub-quantum slivers near a cusp; dropping them is reported as info only.
    expect(result.diagnostics.filter(diagnostic => diagnostic.code !== 'font.degenerate-contour')).toEqual([]);
    expect.soft(await rasterIoU(page, result.path as FixturePath[], { paths: fixture.paths, stroke }), fixture.name)
      .toBeGreaterThanOrEqual(0.995);
  }
});

test('S-03 miter limit boundary matches Canvas at 96 px', async ({ page }) => {
  const engine = await loadEngine();
  // Miter ratio is 1 / sin(theta / 2); these corners sit 2% either side of a limit of 4.
  for (const ratio of [3.92, 4.08]) {
    const half = Math.asin(1 / ratio); const length = 14;
    const paths: FixturePath[] = [{ start: [12 - length * Math.sin(half), 6 + length * Math.cos(half)], segments: [
      { k: 'L', to: [12, 6] }, { k: 'L', to: [12 + length * Math.sin(half), 6 + length * Math.cos(half)] },
    ], closed: false }];
    const stroke = { width: 1.5, cap: 'butt' as const, join: 'miter' as const, miterLimit: 4 };
    const result = engine.outline(paths, stroke);
    expect(result.diagnostics).toEqual([]);
    expect(await rasterIoU(page, result.path as FixturePath[], { paths, stroke }), `ratio ${ratio}`).toBeGreaterThanOrEqual(0.995);
  }
});

test('S-03 fill-only evenodd hole matches Canvas at 96 px', async ({ page }) => {
  const engine = await loadEngine();
  const fills: FixturePath[] = [
    { start: [3, 3], segments: [{ k: 'L', to: [21, 3] }, { k: 'L', to: [21, 21] }, { k: 'L', to: [3, 21] }], closed: true },
    { start: [8, 8], segments: [{ k: 'L', to: [16, 8] }, { k: 'L', to: [16, 16] }, { k: 'L', to: [8, 16] }], closed: true },
  ];
  const result = engine.outline([], { width: 1, cap: 'butt', join: 'miter', miterLimit: 4 }, fills, 'evenodd');
  expect(result.diagnostics).toEqual([]);
  expect(result.path).toHaveLength(2);
  expect(await rasterIoU(page, result.path as FixturePath[], { fills, fillRule: 'evenodd' })).toBeGreaterThanOrEqual(0.995);
});

test('S-03 closed, reversal, dot and overlap contours match Canvas at 96 px', async ({ page }) => {
  const engine = await loadEngine();
  const line: FixturePath = { start: [3, 12], segments: [{ k: 'L', to: [21, 12] }], closed: false };
  const fixtures: Array<{ name: string; paths: FixturePath[]; fills?: FixturePath[]; cap: 'butt' | 'round'; join: 'miter' | 'round' }> = [
    { name: 'closed', paths: [{ start: [4, 4], segments: [
      { k: 'L', to: [20, 4] }, { k: 'L', to: [20, 20] }, { k: 'L', to: [4, 20] },
    ], closed: true }], cap: 'butt', join: 'miter' },
    { name: 'reversal', paths: [{ start: [3, 12], segments: [
      { k: 'L', to: [21, 12] }, { k: 'L', to: [3, 12] },
    ], closed: false }], cap: 'round', join: 'round' },
    { name: 'dot', paths: [{ start: [12, 12], segments: [{ k: 'L', to: [12, 12] }], closed: false }], cap: 'round', join: 'round' },
    { name: 'overlap', paths: [line, { start: [12, 3], segments: [{ k: 'L', to: [12, 21] }], closed: false }],
      fills: [{ start: [10, 10], segments: [{ k: 'L', to: [18, 10] }, { k: 'L', to: [18, 18] },
        { k: 'L', to: [10, 18] }], closed: true }], cap: 'round', join: 'round' },
  ];
  for (const fixture of fixtures) {
    const stroke = { width: 2, cap: fixture.cap, join: fixture.join, miterLimit: 4 };
    const result = engine.outline(fixture.paths, stroke, fixture.fills);
    expect(result.diagnostics).toEqual([]);
    expect(await rasterIoU(page, result.path as FixturePath[], { paths: fixture.paths, fills: fixture.fills, stroke }), fixture.name)
      .toBeGreaterThanOrEqual(0.995);
  }
});
