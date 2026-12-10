import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { toSvg, traceBitmap } from '../../../packages/trace/src/index.js';
import { prepareSvgImportSync } from '../../../packages/import-svg/src/node.js';
import { decodePng } from '../../../packages/export-raster/src/png.js';
import type { IRasterizer } from '../../../packages/export-raster/src/index.js';
import { nodeRasterizer } from '../compiler/node-rasterizer.js';
import { intersectionOverUnion, iouFloor, renderedMask, sourceMask, SYNTHETIC_CASES } from './synthetic.js';

// ADR-030: golden SVGs, importer round trip and raster quality of the clean-room tracer on synthetic bitmaps.
const goldenDir = resolve('tests/fixtures/trace/golden');
const update = process.env.UPDATE_GOLDENS === '1';
const traced = SYNTHETIC_CASES.map(c => ({ ...c, svg: toSvg(traceBitmap(c.image, { upscale: c.upscale })) }));
const gridded = SYNTHETIC_CASES.map(c => ({ name: c.name, svg: toSvg(traceBitmap(c.image, { upscale: c.upscale }), { gridSize: 24 }) }));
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

  it.each(traced)('$name rasterises back to the source bitmap (IoU floor per case)', ({ name, image, upscale, svg }) => {
    const width = image.width * upscale;
    const { png } = rasterizer.render(svg, width);
    const decoded = decodePng(png);
    expect([decoded.width, decoded.height]).toEqual([width, image.height * upscale]);
    const iou = intersectionOverUnion(sourceMask(image, upscale), renderedMask(decoded.rgba));
    expect(iou, `${name} IoU ${iou.toFixed(4)}`).toBeGreaterThanOrEqual(iouFloor(name));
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
