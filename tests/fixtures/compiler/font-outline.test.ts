import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { WasmOutlineEngine } from '../../../packages/outline/src/index.js';
import { contourArea, normalizeWinding, outlineIconForFont, type OutlinePort } from '../../../packages/compiler-core/src/index.js';
import type { PathDataV1 } from '../../../packages/project-model/src/types.js';
import { GOLDEN_CASES } from './golden.js';

let engine: OutlinePort;
beforeAll(async () => {
  engine = await WasmOutlineEngine.create(readFileSync(resolve('packages/outline-wasm/pkg/iconforge_outline_wasm_bg.wasm')));
});

const square = (x: number, y: number, size: number): PathDataV1[number] => ({ start: [x, y], closed: true, segments: [
  { k: 'L', to: [x + size, y] }, { k: 'L', to: [x + size, y + size] }, { k: 'L', to: [x, y + size] }] });

describe('WU-30 font outline stage', () => {
  it('outlines every stroked golden icon into closed, filled, deterministic contours', () => {
    const { project } = GOLDEN_CASES['outline-24']!;
    for (const icon of project.icons) {
      const first = outlineIconForFont(project, icon, engine);
      expect(first.diagnostics.filter(item => item.severity === 'error')).toEqual([]);
      expect(first.path.length).toBeGreaterThan(0);
      expect(first.path.every(subpath => subpath.closed && subpath.segments.length >= 2)).toBe(true);
      expect(outlineIconForFont(project, icon, engine)).toEqual(first);
    }
  });

  it('unions overlapping fills and resolves evenodd holes to opposite winding', () => {
    const { project } = GOLDEN_CASES.filled!;
    const squareIcon = project.icons.find(icon => icon.name === 'square')!;
    const result = outlineIconForFont(project, squareIcon, engine);
    expect(result.path).toHaveLength(1);
    const xs = [result.path[0]!.start, ...result.path[0]!.segments.map(segment => segment.to)].map(point => point[0]);
    expect(Math.min(...xs)).toBe(4.5); // transform applied
    const ring = structuredClone(squareIcon);
    ring.nodes = [{ id: ring.nodes[0]!.id, visible: true, locked: false, type: 'path', fillRule: 'evenodd',
      fill: { kind: 'token', token: 'currentColor' }, path: [square(2, 2, 20), square(6, 6, 12), square(4, 4, 2)] }];
    const cff = outlineIconForFont(project, ring, engine, { flavour: 'cff' });
    const areas = cff.path.map(contourArea);
    expect(areas.filter(area => area < 0)).toHaveLength(1); // outer: counter-clockwise once flipped (y-up)
    expect(areas.filter(area => area > 0)).toHaveLength(2); // holes opposite: evenodd also punches (4,4,2) out of the ring
    const glyf = outlineIconForFont(project, ring, engine, { flavour: 'glyf' });
    expect(glyf.path.map(contourArea).map(Math.sign)).toEqual(areas.map(area => -Math.sign(area)));
  });

  it('fails duotone and opacity layers unless mergeLayers is set', () => {
    const { project } = GOLDEN_CASES.duotone!;
    const icon = project.icons[0]!;
    const failed = outlineIconForFont(project, icon, engine);
    expect(failed.path).toEqual([]);
    expect(failed.diagnostics.map(item => item.code)).toEqual(['font.duotone-unsupported', 'font.duotone-unsupported']);
    const merged = outlineIconForFont(project, icon, engine, { mergeLayers: true });
    expect(merged.diagnostics.filter(item => item.severity === 'error')).toEqual([]);
    expect(merged.path.length).toBeGreaterThan(0);
    const heart = GOLDEN_CASES.filled!.project.icons.find(item => item.name === 'heart')!;
    expect(outlineIconForFont(GOLDEN_CASES.filled!.project, heart, engine).diagnostics[0]?.code).toBe('font.duotone-unsupported');
  });

  it('rejects dashed strokes, expands variants and reports empty glyphs', () => {
    const { project } = GOLDEN_CASES['minimal-1-icon']!;
    const icon = structuredClone(project.icons[0]!);
    icon.nodes.push({ id: '0198e09b-a810-7000-8000-00000000f001', visible: true, locked: false, type: 'line',
      x1: 2, y1: 2, x2: 22, y2: 22, stroke: { paint: { kind: 'token', token: 'currentColor' }, width: 2, cap: 'round', join: 'round', miterLimit: 4, dash: [2, 1] } });
    const dashed = outlineIconForFont(project, icon, engine);
    expect(dashed.diagnostics).toEqual([expect.objectContaining({ code: 'font.dash-unsupported', severity: 'error',
      nodeId: '0198e09b-a810-7000-8000-00000000f001', path: 'box' })]);
    icon.variants = [{ id: '0198e09b-a810-7000-8000-00000000f002', name: 'bare', dimensions: {},
      overrides: [{ op: 'hide', nodeId: icon.nodes[0]!.id }, { op: 'hide', nodeId: icon.nodes[1]!.id }] }];
    const bare = outlineIconForFont(project, icon, engine, { variantId: icon.variants[0]!.id, label: 'box-bare' });
    expect(bare.path).toEqual([]);
    expect(bare.diagnostics).toEqual([expect.objectContaining({ code: 'font.empty-glyph', severity: 'info', path: 'box-bare' })]);
  });

  it('normalizes winding of nested contours by containment depth', () => {
    const outer = square(0, 0, 10);
    const hole = { ...square(2, 2, 6) };
    const island = square(4, 4, 2);
    const result = normalizeWinding([outer, hole, island], 'cff').map(contourArea);
    expect(result.map(Math.sign)).toEqual([-1, 1, -1]);
  });
});
