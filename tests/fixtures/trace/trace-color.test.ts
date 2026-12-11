import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { toSvg, traceColors, type ColorTraceResult, type Layering } from '../../../packages/trace/src/index.js';
import { prepareSvgImportSync } from '../../../packages/import-svg/src/node.js';
import { decodePng } from '../../../packages/export-raster/src/png.js';
import type { IRasterizer } from '../../../packages/export-raster/src/index.js';
import { nodeRasterizer } from '../compiler/node-rasterizer.js';
import { COLOR_CASES, referenceLabels, type ColorCase } from './synthetic-color.js';
import { IOU_SCALE, hexToRgb, perColorIou, shapeToPalette } from './color-metrics.js';

// ADR-030 (T3): goldens, importer round trip, per-colour raster quality and the layering guarantees of the colour tracer.
const goldenDir = resolve('tests/fixtures/trace/golden');
const update = process.env.UPDATE_GOLDENS === '1';
const LAYERINGS: readonly Layering[] = ['stacked', 'cutout'];
let rasterizer: IRasterizer;
beforeAll(async () => { rasterizer = await nodeRasterizer(); });

const traced = COLOR_CASES.flatMap(c => LAYERINGS.map(layering => ({ c, layering, name: `${c.name}-${layering}`, result: traceColors(c.image, { layering }) })));
const ids = (): (() => string) => { let n = 0; return () => `0198e09b-a810-7000-8000-${(0x500 + ++n).toString(16).padStart(12, '0')}`; };

function render(result: ColorTraceResult, size: number): { width: number; height: number; data: Uint8Array } {
  const decoded = decodePng(rasterizer.render(toSvg(result), size).png);
  return { width: decoded.width, height: decoded.height, data: decoded.rgba };
}

/** Pixels (at IOU_SCALE) inside the exact silhouette and at least one source pixel away from its edge or the image border. */
function silhouetteInterior(c: ColorCase): number[] {
  const reference = referenceLabels(c, IOU_SCALE);
  const side = c.image.width * IOU_SCALE;
  const inside = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < side && y < c.image.height * IOU_SCALE && reference[y * side + x]! >= 0;
  const out: number[] = [];
  for (let y = 0; y < c.image.height * IOU_SCALE; y++) for (let x = 0; x < side; x++) {
    let all = true;
    for (let dy = -IOU_SCALE; dy <= IOU_SCALE && all; dy++) for (let dx = -IOU_SCALE; dx <= IOU_SCALE && all; dx++) all = inside(x + dx, y + dy);
    if (all) out.push(y * side + x);
  }
  return out;
}

describe('colour tracer goldens (ADR-030, T3)', () => {
  it.each(traced)('$name matches its golden SVG (UPDATE_GOLDENS=1 regenerates)', ({ name, result }) => {
    const svg = `${toSvg(result)}\n`;
    const path = resolve(goldenDir, `color-${name}.svg`);
    if (update) { mkdirSync(goldenDir, { recursive: true }); writeFileSync(path, svg); }
    expect(existsSync(path), `${path} missing`).toBe(true);
    expect(svg).toBe(readFileSync(path, 'utf8'));
  });

  it.each(COLOR_CASES.map(c => ({ c, name: c.name })))('$name recovers the exact palette of its shapes (anti-aliased tiny icon: within a tolerance)', ({ c }) => {
    const palette = traceColors(c.image).layers.map(layer => layer.color);
    expect(palette).toHaveLength(c.colors);
    const tolerance = c.image.width <= 32 ? 14 : 0;
    for (const shape of c.shapes) {
      const [r, g, b] = hexToRgb(shape.color);
      const nearest = Math.min(...palette.map(hex => Math.max(...hexToRgb(hex).map((v, i) => Math.abs(v - [r, g, b][i]!)))));
      expect(nearest, `${c.name} ${shape.color}`).toBeLessThanOrEqual(tolerance);
    }
  });

  it('asking for fewer colours than the picture has merges the closest, and 2 to 8 never exceeds the request', () => {
    const quad = COLOR_CASES.find(c => c.name === 'quad-logo-96')!;
    for (const n of [2, 3, 4, 5, 8]) expect(traceColors(quad.image, { colors: n }).layers.length).toBeLessThanOrEqual(n);
    expect(traceColors(quad.image, { colors: 4 }).layers).toHaveLength(4);
    expect(traceColors(quad.image, { colors: 2 }).layers).toHaveLength(2);
  });

  it.each(traced)('$name imports through @iconforge/import-svg in strict mode with no diagnostics, one literal-fill path per layer', ({ name, result }) => {
    const next = ids();
    const imported = prepareSvgImportSync(new TextEncoder().encode(toSvg(result, { gridSize: 24 })), { iconId: next(), provenanceId: next(), name: 'traced', nextNodeId: next, strict: true });
    expect(imported.diagnostics, name).toEqual([]);
    expect(imported.conversions ?? [], name).toEqual([]);
    expect(imported.icon.nodes).toHaveLength(result.layers.length);
    imported.icon.nodes.forEach((node, index) => {
      expect(node).toMatchObject({ type: 'path', fillRule: 'evenodd', fill: { kind: 'color', value: result.layers[index]!.color } });
    });
  });

  it.each(traced)('$name: every colour matches the exact shape it came from (IoU through the pinned resvg rasteriser)', ({ c, name, result }) => {
    const iou = perColorIou(c, render(result, c.image.width * IOU_SCALE), result.layers.map(layer => layer.color));
    const floor = c.image.width <= 32 ? 0.93 : 0.96;
    iou.forEach((value, shape) => expect(value, `${name} shape ${shape} IoU ${value.toFixed(4)}`).toBeGreaterThanOrEqual(floor));
  });

  it.each(traced.filter(item => item.layering === 'stacked'))('$name (stacked): no gap pixels, every pixel of the picture away from its outer edge is painted', ({ c, name, result }) => {
    const rendered = render(result, c.image.width * IOU_SCALE);
    const interior = silhouetteInterior(c);
    expect(interior.length).toBeGreaterThan(100);
    const gaps = interior.filter(index => rendered.data[index * 4 + 3]! < 250);
    expect(gaps.length, `${name}: ${gaps.length} of ${interior.length} interior pixels unpainted`).toBe(0);
  });

  it.each(traced.filter(item => item.layering === 'cutout'))('$name (cutout): layers do not overlap beyond sub-pixel slivers along shared edges', ({ c, name, result }) => {
    const size = c.image.width * IOU_SCALE;
    const sides = result.layers.map(layer => render({ ...result, layers: [layer] }, size));
    let both = 0; let painted = 0;
    for (let index = 0; index < size * c.image.height * IOU_SCALE; index++) {
      const hits = sides.filter(side => side.data[index * 4 + 3]! >= 128).length;
      if (hits > 0) painted++;
      if (hits > 1) both++;
    }
    expect(painted).toBeGreaterThan(500);
    expect(both / painted, `${name}: ${both} of ${painted} painted pixels are covered twice`).toBeLessThan(0.005);
  });

  it('stacked and cutout draw the same picture: the visible colours agree pixel for pixel except along colour edges', () => {
    const c = COLOR_CASES.find(item => item.name === 'quad-logo-96')!;
    const side = c.image.width * IOU_SCALE;
    const a = render(traceColors(c.image, { layering: 'stacked' }), side);
    const b = render(traceColors(c.image, { layering: 'cutout' }), side);
    let different = 0; let painted = 0;
    for (let index = 0; index < side * side; index++) {
      if (a.data[index * 4 + 3]! >= 128 || b.data[index * 4 + 3]! >= 128) painted++;
      if (Math.abs(a.data[index * 4]! - b.data[index * 4]!) > 40 || Math.abs(a.data[index * 4 + 1]! - b.data[index * 4 + 1]!) > 40 || Math.abs(a.data[index * 4 + 2]! - b.data[index * 4 + 2]!) > 40) different++;
    }
    expect(different / painted).toBeLessThan(0.01);
  });

  it('maps each shape to its own layer colour (the palette identifies every shape)', () => {
    for (const c of COLOR_CASES) {
      const palette = traceColors(c.image).layers.map(layer => layer.color);
      expect(new Set(shapeToPalette(c, palette)).size, c.name).toBe(c.shapes.length);
    }
  });
});
