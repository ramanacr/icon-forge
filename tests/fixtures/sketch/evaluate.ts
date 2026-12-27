// Sketch stroke engine evaluation (ADR-037), report only: renders every recording twice (the recognised result, then the
// freehand fit) over the 24-unit keylines with the pinned resvg rasterizer, and writes grid.png and evaluation.md.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createResvgRasterizer } from '../../../packages/export-raster/src/index.js';
import { decodePng } from '../../../packages/export-raster/src/png.js';
import { encodePngRgba } from '../../helpers/png.js';
import { fitStroke } from '../../../packages/sketch/src/index.js';
import { RECORDINGS } from '../../../packages/sketch/src/test-recordings.js';
import { maxDeviationFrom, runRecording, tile } from './render.js';
import { longStroke } from './long-stroke.js';

export async function runEvaluation(outDir: string, bundleGzipBytes: number, bundleMinBytes: number): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  const rasterizer = await createResvgRasterizer(readFileSync(resolve('packages/export-raster/node_modules/@resvg/resvg-wasm/index_bg.wasm')));
  const perRow = 4;
  const cell = 26;
  const rows = Math.ceil(RECORDINGS.length / perRow);
  const tiles: string[] = [];
  const placed: { x: number; y: number; markup: string }[] = [];
  const lines = ['# Sketch stroke evaluation', '', `Bundle: ${bundleMinBytes} B minified, ${bundleGzipBytes} B gzip.`, '',
    'grid.png: recordings in this order, left to right and top to bottom, two tiles each: recognised result, then the freehand fit. '
      + 'Grey: raw samples; black: fitted strokes (set width 1.75, 72 % opacity); orange: on-curve nodes; blue: keylines.', '',
    '| Recording | Expected | Recognised (confidence) | Freehand nodes | Max deviation freehand / result (units) |', '| --- | --- | --- | --- | --- |'];
  let correct = 0; let total = 0;
  RECORDINGS.forEach((recording, index) => {
    const results = runRecording(recording);
    const x = (index % perRow) * cell * 2 + 1;
    const y = Math.floor(index / perRow) * cell + 1;
    const shape = tile(recording, results.map(r => r.node), x, y);
    const free = tile(recording, results.map(r => r.freehand), x + cell, y);
    tiles.push(shape, free);
    placed.push({ x, y, markup: shape }, { x: x + cell, y, markup: free });
    results.forEach((result, i) => {
      const expected = recording.expect[i] ?? null;
      const got = result.recognized?.kind ?? null;
      total++; if (got === expected) correct++;
      const samples = recording.strokes[i]!;
      lines.push(`| ${recording.name}${recording.strokes.length > 1 ? ` #${i + 1}` : ''} | ${expected ?? 'freehand'} | ${got ?? 'freehand'}${result.recognized ? ` (${result.recognized.confidence.toFixed(2)})` : ''} `
        + `| ${result.stats.nodes} | ${maxDeviationFrom(samples, result.freehand).toFixed(3)} / ${maxDeviationFrom(samples, result.node).toFixed(3)} |`);
    });
  });
  const width = perRow * cell * 2 + 1; const height = rows * cell + 1;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#f4f4f4"/>${tiles.join('')}</svg>`;
  writeFileSync(join(outDir, 'grid.svg'), svg);
  // The rasterizer renders at most 512 px (and fails on content wholly outside the viewBox), so each tile is rendered on its own
  // (26 units, 312 px) and stitched.
  const scale = 12;
  const pixelWidth = width * scale; const pixelHeight = height * scale;
  const rgba = new Uint8Array(pixelWidth * pixelHeight * 4).fill(0xf4);
  for (const { x, y, markup } of placed) {
    const part = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x - 1} ${y - 1} ${cell} ${cell}"><rect x="${x - 1}" y="${y - 1}" width="${cell}" height="${cell}" fill="#f4f4f4"/>${markup}</svg>`;
    const decoded = decodePng(rasterizer.render(part, cell * scale).png);
    for (let row = 0; row < decoded.height; row++) {
      const py = (y - 1) * scale + row;
      if (py >= pixelHeight) break;
      for (let col = 0; col < decoded.width; col++) {
        const px = (x - 1) * scale + col;
        if (px >= pixelWidth) break;
        for (let c = 0; c < 4; c++) rgba[(py * pixelWidth + px) * 4 + c] = decoded.rgba[(row * decoded.width + col) * 4 + c]!;
      }
    }
  }
  writeFileSync(join(outDir, 'grid.png'), encodePngRgba(pixelWidth, pixelHeight, rgba));
  // Timing: a 2000-sample stroke, 50 runs after 10 warm-up runs.
  const samples = longStroke(2000);
  for (let i = 0; i < 10; i++) fitStroke(samples);
  const times: number[] = [];
  for (let i = 0; i < 50; i++) { const t0 = performance.now(); fitStroke(samples); times.push(performance.now() - t0); }
  times.sort((a, b) => a - b);
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  lines.push('', `Recognition: ${correct} of ${total} strokes as expected.`, '',
    `Timing (2000-sample stroke, Node ${process.version}): mean ${mean.toFixed(2)} ms, median ${times[25]!.toFixed(2)} ms, max ${times[49]!.toFixed(2)} ms.`);
  writeFileSync(join(outDir, 'evaluation.md'), `${lines.join('\n')}\n`);
}
