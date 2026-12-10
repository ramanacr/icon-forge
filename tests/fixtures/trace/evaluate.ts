// Tracer evaluation on bundled starter icons (ADR-030). Report only, not a CI gate: run `node scripts/trace-eval.mjs <out-dir>`.
// Each icon is rendered with the pinned resvg rasterizer (a) at 24 px and traced with an 8x nearest-neighbour upscale, and
// (b) at 192 px and traced directly. Both traces are rendered again at 192 px and compared with the thresholded source raster.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { zlibSync } from 'fflate';
import { createResvgRasterizer, type IRasterizer } from '../../../packages/export-raster/src/index.js';
import { decodePng } from '../../../packages/export-raster/src/png.js';
import { thresholdImage, toSvg, traceBitmap, upscaleMask, type RgbaImage, type TraceResult } from '../../../packages/trace/src/index.js';
import { STARTER_LIBRARY } from '../../../apps/web/src/starter-library.data.js';
import { starterSvg } from '../../../apps/web/src/starter-library.js';

interface ModeResult { iou: number; nodes: number; segments: number; cubics: number; bytes: number; ms: number; threshold: number }
interface Row { name: string; small: ModeResult; large: ModeResult; direct: ModeResult }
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

function timedTrace(image: RgbaImage, upscale: number): { result: TraceResult; ms: number } {
  let result = traceBitmap(image, { upscale });
  const runs = 5;
  const start = performance.now();
  for (let k = 0; k < runs; k++) result = traceBitmap(image, { upscale });
  return { result, ms: (performance.now() - start) / runs };
}

function evaluateMode(rasterizer: IRasterizer, source: RgbaImage, upscale: number): { metrics: ModeResult; tiles: Tiles } {
  const { result, ms } = timedTrace(source, upscale);
  const svg = toSvg(result);
  const sourceMask = upscaleMask(thresholdImage(source, result.threshold, false).mask, upscale).bits;
  const traced = render(rasterizer, svg, source.width * upscale);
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

/** Columns: source | traced | difference (red: missing in trace, blue: extra in trace). */
function grid(tiles: Tiles[]): Uint8Array {
  const gap = 8;
  const columns = 3;
  const width = columns * TILE + (columns + 1) * gap;
  const height = tiles.length * (TILE + gap) + gap;
  const rgb = new Uint8Array(width * height * 3).fill(200);
  tiles.forEach((tile, row) => {
    for (let column = 0; column < columns; column++) {
      const left = gap + column * (TILE + gap);
      const top = gap + row * (TILE + gap);
      for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
        const s = tile.source[y * TILE + x]!; const t = tile.traced[y * TILE + x]!;
        let colour: [number, number, number];
        if (column === 0) colour = s ? [23, 35, 61] : [255, 255, 255];
        else if (column === 1) colour = t ? [23, 35, 61] : [255, 255, 255];
        else colour = s && !t ? [220, 40, 40] : !s && t ? [40, 90, 230] : s ? [150, 156, 170] : [255, 255, 255];
        rgb.set(colour, ((top + y) * width + left + x) * 3);
      }
    }
  });
  return encodePng(width, height, rgb);
}

const fixed = (value: number, digits: number): string => value.toFixed(digits);
const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

export async function runEvaluation(outDir: string, bundleGzipBytes: number, bundleMinBytes: number): Promise<void> {
  const rasterizer = await createResvgRasterizer(readFileSync(resolve('packages/export-raster/node_modules/@resvg/resvg-wasm/index_bg.wasm')));
  mkdirSync(outDir, { recursive: true });
  const picks = STARTER_LIBRARY.filter((_, index) => index % 25 === 0);
  const rows: Row[] = [];
  const smallTiles: Tiles[] = [];
  const largeTiles: Tiles[] = [];
  for (const entry of picks) {
    const svg = starterSvg(entry);
    const small = evaluateMode(rasterizer, render(rasterizer, svg, 24), 8);
    const large = evaluateMode(rasterizer, render(rasterizer, svg, TILE), 1);
    // Extra reference point: the same 24 px raster traced without upscaling (compared at 24 px).
    const direct = evaluateMode(rasterizer, render(rasterizer, svg, 24), 1);
    rows.push({ name: entry.name, small: small.metrics, large: large.metrics, direct: direct.metrics });
    smallTiles.push(small.tiles); largeTiles.push(large.tiles);
    writeFileSync(join(outDir, `traced-${entry.name}-192.svg`), toSvg(traceBitmap(render(rasterizer, svg, TILE))));
  }
  writeFileSync(join(outDir, 'comparison-24px-x8.png'), grid(smallTiles));
  writeFileSync(join(outDir, 'comparison-192px.png'), grid(largeTiles));
  writeFileSync(join(outDir, 'evaluation.json'), `${JSON.stringify({ bundleGzipBytes, bundleMinBytes, rows }, null, 2)}\n`);
  const summary = (pick: (row: Row) => ModeResult): string => {
    const values = rows.map(pick);
    return `IoU mean ${fixed(mean(values.map(v => v.iou)), 4)}, min ${fixed(Math.min(...values.map(v => v.iou)), 4)}; `
      + `nodes mean ${fixed(mean(values.map(v => v.nodes)), 1)} (min ${Math.min(...values.map(v => v.nodes))}, max ${Math.max(...values.map(v => v.nodes))}); `
      + `bytes mean ${fixed(mean(values.map(v => v.bytes)), 0)}; trace time mean ${fixed(mean(values.map(v => v.ms)), 2)} ms`;
  };
  const lines = [
    '# Clean-room tracer evaluation (ADR-030, report only)', '',
    `${rows.length} bundled starter icons (every 25th of ${STARTER_LIBRARY.length}), rendered with the pinned resvg WASM. `
      + 'IoU compares the thresholded source raster with the traced SVG rendered by the same rasterizer, at 192 px in both modes. '
      + 'Default options (Otsu threshold, corner threshold 1, curve merging on, tolerance 0.2).', '',
    `- 24 px source, traced with upscale 8: ${summary(row => row.small)}`,
    `- 192 px source, traced directly: ${summary(row => row.large)}`,
    `- Reference, 24 px source traced without upscaling (compared at 24 px): ${summary(row => row.direct)}`,
    `- Bundle: esbuild --minify of packages/trace/src/index.ts = ${bundleMinBytes} bytes, ${bundleGzipBytes} bytes gzip -9`, '',
    'Comparison grids: `comparison-24px-x8.png` and `comparison-192px.png`, one row per icon in table order; columns are source, '
      + 'traced, difference (red = missing in the trace, blue = extra in the trace).', '',
    '| Icon | 24×8 IoU | nodes | cubics | bytes | ms | 192 IoU | nodes | cubics | bytes | ms |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...rows.map(row => `| ${row.name} | ${fixed(row.small.iou, 4)} | ${row.small.nodes} | ${row.small.cubics} | ${row.small.bytes} | `
      + `${fixed(row.small.ms, 2)} | ${fixed(row.large.iou, 4)} | ${row.large.nodes} | ${row.large.cubics} | ${row.large.bytes} | ${fixed(row.large.ms, 2)} |`),
    '',
  ];
  writeFileSync(join(outDir, 'evaluation.md'), lines.join('\n'));
  process.stdout.write(`${lines.slice(4, 8).join('\n')}\n`);
}
