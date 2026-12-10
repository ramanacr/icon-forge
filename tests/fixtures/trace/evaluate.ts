// Tracer evaluation on bundled starter icons (ADR-030). Report only, not a CI gate: run `node scripts/trace-eval.mjs <out-dir>`.
// Each icon is rendered with the pinned resvg rasterizer at 24 px (16, 32 and 48 px for the summary) and traced (a) with the T1
// mode, an 8x nearest-neighbour upscale, and (b) with the T2 default, the automatic smooth upscale. Both are rendered again at
// 192 px and compared with the thresholded 192 px render of the icon itself (the truth, not the 24 px source). The 192 px source
// traced directly is the reference for what the method does with enough resolution.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { zlibSync } from 'fflate';
import { createResvgRasterizer, type IRasterizer } from '../../../packages/export-raster/src/index.js';
import { decodePng } from '../../../packages/export-raster/src/png.js';
import { autoUpscaleFactor, thresholdImage, toSvg, traceBitmap, TRACER_VERSION, upscaleMask, type RgbaImage, type TraceOptions, type TraceResult } from '../../../packages/trace/src/index.js';
import { STARTER_LIBRARY } from '../../../apps/web/src/starter-library.data.js';
import { starterSvg } from '../../../apps/web/src/starter-library.js';

interface ModeResult { iou: number; nodes: number; segments: number; cubics: number; bytes: number; ms: number; threshold: number }
interface Row { name: string; nearest: ModeResult; smooth: ModeResult; large: ModeResult; direct: ModeResult }
interface Tiles { source: Uint8Array; traced: Uint8Array }

const TILE = 192;

function render(rasterizer: IRasterizer, svg: string, size: number): RgbaImage {
  const decoded = decodePng(rasterizer.render(svg, size).png);
  return { width: decoded.width, height: decoded.height, data: decoded.rgba };
}

function iou(a: Uint8Array, b: Uint8Array): number {
  let both = 0; let either = 0;
  for (let i = 0; i < a.length; i++) { both += a[i]! & b[i]!; either += a[i]! | b[i]!; }
  return either === 0 ? 1 : both / either;
}

function timedTrace(image: RgbaImage, options: TraceOptions): { result: TraceResult; ms: number } {
  let result = traceBitmap(image, options);
  const runs = 5;
  const start = performance.now();
  for (let k = 0; k < runs; k++) result = traceBitmap(image, options);
  return { result, ms: (performance.now() - start) / runs };
}

/** `truth` is the mask the trace is compared with, at TILE x TILE; undefined compares with the source's own upscaled mask. */
function evaluateMode(rasterizer: IRasterizer, source: RgbaImage, options: TraceOptions, truth?: Uint8Array): { metrics: ModeResult; tiles: Tiles } {
  const { result, ms } = timedTrace(source, options);
  const svg = toSvg(result);
  const factor = typeof options.upscale === 'number' ? options.upscale : 1;
  const sourceMask = truth ?? upscaleMask(thresholdImage(source, result.threshold, false).mask, factor).bits;
  const traced = render(rasterizer, svg, truth ? TILE : source.width * factor);
  const tracedMask = new Uint8Array(sourceMask.length);
  for (let i = 0; i < tracedMask.length; i++) tracedMask[i] = traced.data[i * 4 + 3]! >= 128 ? 1 : 0;
  return {
    metrics: { iou: iou(sourceMask, tracedMask), nodes: result.stats.nodeCount, segments: result.stats.lineCount + result.stats.cubicCount,
      cubics: result.stats.cubicCount, bytes: new TextEncoder().encode(svg).length, ms, threshold: result.threshold },
    tiles: { source: sourceMask, traced: tracedMask },
  };
}

// --- PNG writer for the comparison grids (RGB, zlib via fflate) ---
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  return table;
})();
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function encodePng(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const raw = new Uint8Array(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width); view.setUint32(4, height); header[8] = 8; header[9] = 2;
  const parts = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlibSync(raw, { level: 9 })),
    chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

type Colour = [number, number, number];
const INK: Colour = [23, 35, 61];
const PAPER: Colour = [255, 255, 255];

/** One grid cell: a function from tile pixel to colour. */
type Cell = (x: number, y: number) => Colour;
const plain = (mask: Uint8Array): Cell => (x, y) => (mask[y * TILE + x] ? INK : PAPER);
/** Red: in the truth but missing in the trace; blue: extra in the trace. */
const difference = (truth: Uint8Array, traced: Uint8Array): Cell => (x, y) => {
  const t = truth[y * TILE + x]!; const r = traced[y * TILE + x]!;
  return t && !r ? [220, 40, 40] : !t && r ? [40, 90, 230] : t ? [150, 156, 170] : PAPER;
};

/** One row per icon, one column per cell function. */
function grid(rows: Cell[][]): Uint8Array {
  const gap = 8;
  const columns = rows[0]!.length;
  const width = columns * TILE + (columns + 1) * gap;
  const height = rows.length * (TILE + gap) + gap;
  const rgb = new Uint8Array(width * height * 3).fill(200);
  rows.forEach((row, rowIndex) => row.forEach((cell, column) => {
    const left = gap + column * (TILE + gap);
    const top = gap + rowIndex * (TILE + gap);
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) rgb.set(cell(x, y), ((top + y) * width + left + x) * 3);
  }));
  return encodePng(width, height, rgb);
}

const fixed = (value: number, digits: number): string => value.toFixed(digits);
const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
const NEAREST_T1: TraceOptions = { upscale: 8, resample: 'nearest' };
const SMOOTH_T2: TraceOptions = {};

function truthMask(rasterizer: IRasterizer, svg: string): Uint8Array {
  return thresholdImage(render(rasterizer, svg, TILE), 'otsu', false).mask.bits;
}

export async function runEvaluation(outDir: string, bundleGzipBytes: number, bundleMinBytes: number): Promise<void> {
  const rasterizer = await createResvgRasterizer(readFileSync(resolve('packages/export-raster/node_modules/@resvg/resvg-wasm/index_bg.wasm')));
  mkdirSync(outDir, { recursive: true });
  const picks = STARTER_LIBRARY.filter((_, index) => index % 25 === 0);
  const rows: Row[] = [];
  const smallCells: Cell[][] = [];
  const largeCells: Cell[][] = [];
  for (const entry of picks) {
    const svg = starterSvg(entry);
    const truth = truthMask(rasterizer, svg);
    const source24 = render(rasterizer, svg, 24);
    const nearest = evaluateMode(rasterizer, source24, NEAREST_T1, truth);
    const smooth = evaluateMode(rasterizer, source24, SMOOTH_T2, truth);
    const large = evaluateMode(rasterizer, render(rasterizer, svg, TILE), {}, undefined);
    // Extra reference point: the same 24 px raster traced without upscaling (compared at 24 px).
    const direct = evaluateMode(rasterizer, source24, { upscale: 1 });
    rows.push({ name: entry.name, nearest: nearest.metrics, smooth: smooth.metrics, large: large.metrics, direct: direct.metrics });
    // The 24 px source enlarged eight times with nearest neighbour is what the eye sees as the pixel staircase.
    const enlarged = upscaleMask(thresholdImage(source24, 'otsu', false).mask, 8).bits;
    smallCells.push([plain(truth), plain(enlarged), plain(nearest.tiles.traced), plain(smooth.tiles.traced),
      difference(truth, nearest.tiles.traced), difference(truth, smooth.tiles.traced)]);
    largeCells.push([plain(large.tiles.source), plain(large.tiles.traced), difference(large.tiles.source, large.tiles.traced)]);
    writeFileSync(join(outDir, `traced-${entry.name}-192.svg`), toSvg(traceBitmap(render(rasterizer, svg, TILE))));
    writeFileSync(join(outDir, `traced-${entry.name}-24px-smooth.svg`), toSvg(traceBitmap(source24)));
  }
  writeFileSync(join(outDir, 'comparison-24px-nearest-vs-smooth.png'), grid(smallCells));
  writeFileSync(join(outDir, 'comparison-192px.png'), grid(largeCells));

  // Summary over several source sizes: how close is each mode to the 192 px truth.
  const sizes: { size: number; nearest: ModeResult[]; smooth: ModeResult[] }[] = [];
  for (const size of [16, 24, 32, 48]) {
    const entry = { size, nearest: [] as ModeResult[], smooth: [] as ModeResult[] };
    for (const pick of picks) {
      const svg = starterSvg(pick);
      const truth = truthMask(rasterizer, svg);
      const source = render(rasterizer, svg, size);
      entry.nearest.push(evaluateMode(rasterizer, source, NEAREST_T1, truth).metrics);
      entry.smooth.push(evaluateMode(rasterizer, source, SMOOTH_T2, truth).metrics);
    }
    sizes.push(entry);
  }
  writeFileSync(join(outDir, 'evaluation.json'), `${JSON.stringify({ tracerVersion: TRACER_VERSION, bundleGzipBytes, bundleMinBytes, rows,
    sizes: sizes.map(item => ({ size: item.size, nearest: item.nearest, smooth: item.smooth })) }, null, 2)}\n`);
  const summary = (values: ModeResult[]): string =>
    `IoU mean ${fixed(mean(values.map(v => v.iou)), 4)}, min ${fixed(Math.min(...values.map(v => v.iou)), 4)}; `
    + `nodes mean ${fixed(mean(values.map(v => v.nodes)), 1)} (min ${Math.min(...values.map(v => v.nodes))}, max ${Math.max(...values.map(v => v.nodes))}); `
    + `bytes mean ${fixed(mean(values.map(v => v.bytes)), 0)}; trace time mean ${fixed(mean(values.map(v => v.ms)), 2)} ms`;
  const lines = [
    `# Clean-room tracer evaluation (ADR-030, report only, tracer ${TRACER_VERSION})`, '',
    `${rows.length} bundled starter icons (every 25th of ${STARTER_LIBRARY.length}), rendered with the pinned resvg WASM. `
      + 'Small sources (16 to 48 px) are traced in two ways: `nearest` is the T1 mode (upscale 8, nearest neighbour) and `smooth` is the T2 default '
      + '(automatic factor, cubic interpolation of the anti-aliased luminance before thresholding). Each trace is rendered at 192 px and its IoU is '
      + 'measured against the thresholded 192 px render of the icon itself, so it rewards the designer\'s shape, not the source pixels. '
      + 'Default options otherwise (Otsu threshold, corner threshold 1, curve merging on, tolerance 0.2).', '',
    '## 24 px source (the 18 icons)', '',
    `- nearest, upscale 8: ${summary(rows.map(row => row.nearest))}`,
    `- smooth, automatic (7x): ${summary(rows.map(row => row.smooth))}`,
    `- Reference, 192 px source traced directly (IoU against its own mask): ${summary(rows.map(row => row.large))}`,
    `- Reference, 24 px source traced without upscaling (compared at 24 px): ${summary(rows.map(row => row.direct))}`,
    `- Bundle: esbuild --minify of packages/trace/src/index.ts = ${bundleMinBytes} bytes, ${bundleGzipBytes} bytes gzip -9`, '',
    '## Other source sizes (mean over the 18 icons)', '',
    '| Source | nearest IoU | nearest nodes | smooth IoU | smooth nodes | smooth factor |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    ...sizes.map(item => `| ${item.size} px | ${fixed(mean(item.nearest.map(v => v.iou)), 4)} | ${fixed(mean(item.nearest.map(v => v.nodes)), 1)} | `
      + `${fixed(mean(item.smooth.map(v => v.iou)), 4)} | ${fixed(mean(item.smooth.map(v => v.nodes)), 1)} | ${autoUpscaleFactor(item.size, item.size)}x |`), '',
    'Comparison grids: `comparison-24px-nearest-vs-smooth.png`, one row per icon in table order; columns are the 192 px truth, the 24 px source '
      + 'enlarged 8x (nearest neighbour), the nearest trace, the smooth trace, then the difference of each trace from the truth '
      + '(red = missing in the trace, blue = extra in the trace). `comparison-192px.png` has source, traced and difference for the 192 px source.', '',
    '| Icon | nearest IoU | nodes | bytes | smooth IoU | nodes | bytes | 192 IoU | nodes | bytes |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...rows.map(row => `| ${row.name} | ${fixed(row.nearest.iou, 4)} | ${row.nearest.nodes} | ${row.nearest.bytes} | ${fixed(row.smooth.iou, 4)} | ${row.smooth.nodes} | `
      + `${row.smooth.bytes} | ${fixed(row.large.iou, 4)} | ${row.large.nodes} | ${row.large.bytes} |`),
    '',
  ];
  writeFileSync(join(outDir, 'evaluation.md'), lines.join('\n'));
  process.stdout.write(`${lines.slice(4, 20).join('\n')}\n`);
}
