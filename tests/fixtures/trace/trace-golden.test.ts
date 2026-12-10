import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { autoUpscaleFactor, toSvg, traceBitmap, type TraceOptions } from '../../../packages/trace/src/index.js';
import { prepareSvgImportSync } from '../../../packages/import-svg/src/node.js';
import { decodePng } from '../../../packages/export-raster/src/png.js';
import type { IRasterizer } from '../../../packages/export-raster/src/index.js';
import { nodeRasterizer } from '../compiler/node-rasterizer.js';
import { intersectionOverUnion, iouFloor, renderedMask, sourceMask, SYNTHETIC_CASES, type SyntheticCase } from './synthetic.js';

// ADR-030: golden SVGs, importer round trip and raster quality of the clean-room tracer on synthetic bitmaps.
const goldenDir = resolve('tests/fixtures/trace/golden');
const update = process.env.UPDATE_GOLDENS === '1';
const traceOptions = (c: SyntheticCase): TraceOptions => ({ upscale: c.upscale, ...(c.resample ? { resample: c.resample } : {}) });
const traced = SYNTHETIC_CASES.map(c => ({ ...c, svg: toSvg(traceBitmap(c.image, traceOptions(c))) }));
const gridded = SYNTHETIC_CASES.map(c => ({ name: c.name, svg: toSvg(traceBitmap(c.image, traceOptions(c)), { gridSize: 24 }) }));
let rasterizer: IRasterizer;
beforeAll(async () => { rasterizer = await nodeRasterizer(); });

const ids = (): (() => string) => { let n = 0; return () => `0198e09b-a810-7000-8000-${(0x100 + ++n).toString(16).padStart(12, '0')}`; };

describe('clean-room tracer goldens (ADR-030)', () => {
  it.each(traced)('$name matches its golden SVG (UPDATE_GOLDENS=1 regenerates)', ({ name, svg }) => {
    const path = resolve(goldenDir, `${name}.svg`);
    if (update) { mkdirSync(goldenDir, { recursive: true }); writeFileSync(path, `${svg}\n`); }
    expect(existsSync(path), `${path} missing`).toBe(true);
    expect(`${svg}\n`).toBe(readFileSync(path, 'utf8'));
  });

  it.each([...traced, ...gridded.map(g => ({ ...g, name: `${g.name} (grid 24)` }))])(
    '$name imports through @iconforge/import-svg in strict mode with no diagnostics', ({ name, svg }) => {
      const next = ids();
      const imported = prepareSvgImportSync(new TextEncoder().encode(svg), { iconId: next(), provenanceId: next(), name: 'traced',
        nextNodeId: next, strict: true });
      expect(imported.diagnostics, name).toEqual([]);
      expect(imported.conversions ?? [], name).toEqual([]);
      expect(imported.icon.nodes).toHaveLength(1);
      expect(imported.icon.nodes[0]).toMatchObject({ type: 'path', fillRule: 'evenodd' });
    });

  it.each(traced)('$name rasterises back to the source bitmap (IoU floor per case)', ({ name, image, upscale, svg, reference }) => {
    const width = image.width * upscale;
    const { png } = rasterizer.render(svg, width);
    const decoded = decodePng(png);
    expect([decoded.width, decoded.height]).toEqual([width, image.height * upscale]);
    const iou = intersectionOverUnion(reference ?? sourceMask(image, upscale), renderedMask(decoded.rgba));
    expect(iou, `${name} IoU ${iou.toFixed(4)}`).toBeGreaterThanOrEqual(iouFloor(name));
  });

  it('the automatic upscale of the anti-aliased cases is the factor they are traced with, and the default options reproduce them', () => {
    for (const c of SYNTHETIC_CASES.filter(item => item.name.startsWith('aa-'))) {
      expect(autoUpscaleFactor(c.image.width, c.image.height), c.name).toBe(c.upscale);
      expect(toSvg(traceBitmap(c.image)), c.name).toBe(toSvg(traceBitmap(c.image, { upscale: c.upscale })));
    }
  });

  it('the smooth upscale beats the nearest-neighbour upscale on anti-aliased tiny icons: closer to the exact shape, fewer nodes', () => {
    for (const c of SYNTHETIC_CASES.filter(item => item.name.startsWith('aa-'))) {
      const width = c.image.width * c.upscale;
      const score = (resample: 'smooth' | 'nearest'): { iou: number; nodes: number } => {
        const result = traceBitmap(c.image, { upscale: c.upscale, resample });
        const rendered = decodePng(rasterizer.render(toSvg(result), width).png);
        return { iou: intersectionOverUnion(c.reference!, renderedMask(rendered.rgba)), nodes: result.stats.nodeCount };
      };
      const smooth = score('smooth'); const nearest = score('nearest');
      expect(smooth.iou, `${c.name} IoU smooth ${smooth.iou.toFixed(4)} vs nearest ${nearest.iou.toFixed(4)}`).toBeGreaterThan(nearest.iou);
      expect(smooth.nodes, `${c.name} nodes smooth ${smooth.nodes} vs nearest ${nearest.nodes}`).toBeLessThan(nearest.nodes);
    }
  });

  it('keeps the grid output inside the 24 viewBox', () => {
    for (const { svg } of gridded) {
      expect(svg).toContain('viewBox="0 0 24 24"');
      const numbers = (svg.match(/d="([^"]*)"/)![1]!.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
      expect(Math.min(...numbers)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...numbers)).toBeLessThanOrEqual(24);
    }
  });
});
