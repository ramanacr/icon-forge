import { describe, expect, it } from 'vitest';
import type { SceneNodeV1 } from '@iconforge/project-model';
import { fitToCanvas, type CanvasFit } from './fit-canvas.js';
import { prepareSvgImportSync } from './node.js';
import { paintedExtent } from './viewport.js';

const fit: CanvasFit = { width: 24, height: 24, safeArea: { top: 2, right: 2, bottom: 2, left: 2 } };
const stroke = { paint: { kind: 'token' as const, token: 'currentColor' }, width: 25, cap: 'round' as const, join: 'round' as const,
  miterLimit: 4, dash: [50, 25] };
const ids = (): (() => string) => { let n = 0; return () => `0198e09b-a810-7000-8000-${(0x500 + ++n).toString(16).padStart(12, '0')}`; };
const options = { iconId: '0198e09b-a810-7000-8000-000000000001', provenanceId: '0198e09b-a810-7000-8000-000000000002', name: 'big' };
const bytes = (source: string): Uint8Array => new TextEncoder().encode(source);

describe('fit imported art to the project canvas', () => {
  it('does nothing when the viewBox already is the canvas', () => {
    expect(fitToCanvas([0, 0, 24, 24], [], fit)).toBeNull();
  });

  it('scales a 500 x 500 icon uniformly, scaling strokes and dashes with it, and quantizes', () => {
    const line: SceneNodeV1 = { id: 'a', type: 'line', visible: true, locked: false, x1: 100, y1: 100, x2: 400, y2: 400, stroke };
    const rect: SceneNodeV1 = { id: 'b', type: 'rect', visible: true, locked: false, x: 125, y: 125, width: 250, height: 250,
      rx: 50, ry: 50, fill: { kind: 'token', token: 'currentColor' } };
    const result = fitToCanvas([0, 0, 500, 500], [line, rect], fit)!;
    expect(result.viewBox).toEqual([0, 0, 24, 24]);
    expect(result.insideSafeArea).toBe(false);
    expect(result.scale).toBeCloseTo(0.048, 9);
    expect(result.nodes[0]).toMatchObject({ x1: 4.8, y1: 4.8, x2: 19.2, y2: 19.2,
      stroke: { width: 1.2, dash: [2.4, 1.2] } });
    expect(result.nodes[1]).toMatchObject({ x: 6, y: 6, width: 12, height: 12, rx: 2.4, ry: 2.4 });
  });

  it('centres a non-square viewBox and honours a viewBox origin', () => {
    const rect: SceneNodeV1 = { id: 'a', type: 'rect', visible: true, locked: false, x: 1000, y: 500, width: 100, height: 50,
      rx: 0, ry: 0, fill: { kind: 'token', token: 'currentColor' } };
    const result = fitToCanvas([1000, 500, 100, 50], [rect], fit)!;
    // scale 0.24: the 100 x 50 box becomes 24 x 12, centred vertically at y 6..18; art edge to edge crosses the safe area,
    // so the scale is reduced to fit 20 x 20 (0.2) and the art is centred.
    expect(result.insideSafeArea).toBe(true);
    expect(result.scale).toBe(0.2);
    expect(result.nodes[0]).toMatchObject({ x: 2, y: 7, width: 20, height: 10 });
  });

  it('keeps full-canvas scale when the art already sits inside the safe area', () => {
    const rect: SceneNodeV1 = { id: 'a', type: 'rect', visible: true, locked: false, x: 100, y: 50, width: 100, height: 50,
      rx: 0, ry: 0, fill: { kind: 'token', token: 'currentColor' } };
    const result = fitToCanvas([0, 0, 300, 200], [rect], fit)!;
    expect(result.insideSafeArea).toBe(false);
    expect(result.scale).toBe(0.08);
    // 300 x 200 at 0.08 is 24 x 16, centred vertically (offset 4).
    expect(result.nodes[0]).toMatchObject({ x: 8, y: 8, width: 8, height: 4 });
  });

  it('keeps art inside the safe area with the stroke included', () => {
    const circle: SceneNodeV1 = { id: 'a', type: 'ellipse', visible: true, locked: false, cx: 256, cy: 256, rx: 256, ry: 256,
      stroke: { ...stroke, width: 40, dash: [] } };
    const result = fitToCanvas([0, 0, 512, 512], [circle], fit)!;
    expect(result.insideSafeArea).toBe(true);
    const extent = paintedExtent(result.nodes[0]!)!;
    expect(extent.minX).toBeGreaterThanOrEqual(2 - 0.01);
    expect(extent.maxX).toBeLessThanOrEqual(22 + 0.01);
    expect(extent.minY).toBeGreaterThanOrEqual(2 - 0.01);
    expect(extent.maxY).toBeLessThanOrEqual(22 + 0.01);
    expect((extent.minX + extent.maxX) / 2).toBeCloseTo(12, 2);
  });

  it('carries the shift through node transforms and groups without touching their linear part', () => {
    const inner: SceneNodeV1 = { id: 'c', type: 'rect', visible: true, locked: false, x: 0, y: 0, width: 100, height: 100,
      rx: 0, ry: 0, fill: { kind: 'token', token: 'currentColor' } };
    const group: SceneNodeV1 = { id: 'g', type: 'group', visible: true, locked: false, children: [
      { ...inner, transform: [0, 1, -1, 0, 300, 100] }] };
    const withTransform: SceneNodeV1 = { id: 'g2', type: 'group', visible: true, locked: false, transform: [1, 0, 0, 1, 50, 50],
      children: [{ ...inner, id: 'd' }] };
    const result = fitToCanvas([0, 0, 500, 500], [group, withTransform], fit)!;
    const [first, second] = result.nodes as Extract<SceneNodeV1, { type: 'group' }>[];
    // No group transform: the shift passes down, the child's own translation scales (300 * 0.048 = 14.4, 100 * 0.048 = 4.8).
    expect(first!.transform).toBeUndefined();
    expect(first!.children[0]).toMatchObject({ transform: [0, 1, -1, 0, 14.4, 4.8], width: 4.8, height: 4.8 });
    expect(second!.transform).toEqual([1, 0, 0, 1, 2.4, 2.4]);
    expect(second!.children[0]).toMatchObject({ x: 0, y: 0, width: 4.8 });
    expect(paintedExtent(second!)!.maxX).toBeCloseTo(7.2, 9);
  });

  it('fits in the same import, with a diagnostic, and leaves a matching import untouched', () => {
    const big = prepareSvgImportSync(bytes('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500"><rect x="100" y="100" width="300" height="300" fill="currentColor"/></svg>'),
      { ...options, nextNodeId: ids(), fit });
    expect(big.icon.viewBox).toEqual([0, 0, 24, 24]);
    expect(big.icon.nodes[0]).toMatchObject({ x: 4.8, y: 4.8, width: 14.4, height: 14.4 });
    expect(big.diagnostics).toEqual([{ code: 'import.canvas-fitted', severity: 'info',
      message: 'Scaled from 500 × 500 to the 24 × 24 canvas (×0.048) and centred; stroke widths scaled with it' }]);
    const bleed = prepareSvgImportSync(bytes('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500"><rect width="500" height="500" fill="currentColor"/></svg>'),
      { ...options, nextNodeId: ids(), fit });
    expect(bleed.diagnostics[0]).toMatchObject({ severity: 'warning', message: expect.stringContaining('reduced to stay inside the safe area') });
    expect(bleed.icon.nodes[0]).toMatchObject({ x: 2, y: 2, width: 20, height: 20 });
    const same = prepareSvgImportSync(bytes('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="5" height="5" fill="currentColor"/></svg>'),
      { ...options, nextNodeId: ids(), fit });
    expect(same.diagnostics).toEqual([]);
    expect(same.icon.nodes[0]).toMatchObject({ x: 0, y: 0, width: 5 });
    const keep = prepareSvgImportSync(bytes('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500"><rect width="5" height="5"/></svg>'),
      { ...options, nextNodeId: ids() });
    expect(keep.icon.viewBox).toEqual([0, 0, 500, 500]);
  });
});
