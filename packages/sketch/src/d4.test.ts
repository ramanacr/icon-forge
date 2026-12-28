import { describe, expect, it } from 'vitest';
import type { PathDataV1 } from '@iconforge/project-model';
import { mirrorNode, symmetryNodes } from './index.js';
import { curvatureNode, curvatureSubpath, relaxPath } from './tools.js';
import { bezierPoint } from './fit.js';
import type { Point, SketchNode } from './types.js';

const centre = { x: 12, y: 12 };

/** Points along a path, for distance checks. */
function samples(path: PathDataV1): Point[] {
  const out: Point[] = [];
  for (const sub of path) {
    let from = { x: sub.start[0], y: sub.start[1] };
    for (const s of sub.segments) {
      const to = { x: s.to[0], y: s.to[1] };
      const c = s.k === 'C' ? { p0: from, p1: { x: s.c1[0], y: s.c1[1] }, p2: { x: s.c2[0], y: s.c2[1] }, p3: to }
        : { p0: from, p1: from, p2: to, p3: to };
      for (let k = 0; k <= 32; k++) out.push(bezierPoint(c, k / 32));
      from = to;
    }
  }
  return out;
}
const distanceTo = (p: Point, path: PathDataV1): number => Math.min(...samples(path).map(o => Math.sqrt((p.x - o.x) * (p.x - o.x) + (p.y - o.y) * (p.y - o.y))));

describe('curvature pen', () => {
  const clicked = [{ x: 4, y: 12 }, { x: 8, y: 6 }, { x: 16, y: 6 }, { x: 20, y: 12 }];

  it('passes through every point, with one segment per pair (golden)', () => {
    expect(curvatureSubpath(clicked, false)).toEqual({ start: [4, 12], closed: false, segments: [
      { k: 'C', c1: [5, 9.5], c2: [6, 7], to: [8, 6] },
      { k: 'C', c1: [10, 5], c2: [14, 5], to: [16, 6] },
      { k: 'C', c1: [18, 7], c2: [19, 9.5], to: [20, 12] },
    ] });
  });

  it('keeps a smooth point smooth and a corner sharp', () => {
    const smooth = curvatureSubpath(clicked, false)!.segments;
    const [a, b] = [smooth[0]!, smooth[1]!];
    if (a.k !== 'C' || b.k !== 'C') throw new Error('curves expected');
    // In and out handles at (8, 6) are collinear.
    expect((8 - a.c2[0]) * (b.c1[1] - 6) - (6 - a.c2[1]) * (b.c1[0] - 8)).toBeCloseTo(0, 1);
    const sharp = curvatureSubpath([clicked[0]!, { ...clicked[1]!, corner: true }, clicked[2]!], false)!.segments;
    expect(sharp.map(s => s.k)).toEqual(['L', 'L']);
  });

  it('closes into a loop and fills it in a filled set', () => {
    const closed = curvatureSubpath([...clicked, clicked[0]!], true)!;
    expect(closed.closed).toBe(true);
    expect(closed.segments).toHaveLength(4);
    expect(curvatureNode(clicked, true, { style: { visualLanguage: 'filled' } })).toMatchObject({ type: 'path', fill: { kind: 'token' } });
    expect(curvatureNode(clicked, true)).toMatchObject({ fill: { kind: 'none' }, stroke: { width: 1.75 } });
  });

  it('is deterministic, never overshoots wildly, and needs two distinct points', () => {
    const uneven = [{ x: 2, y: 12 }, { x: 20, y: 12 }, { x: 21, y: 13 }, { x: 21.5, y: 20 }];
    expect(JSON.stringify(curvatureSubpath(uneven, false))).toBe(JSON.stringify(curvatureSubpath(uneven, false)));
    for (const p of samples([curvatureSubpath(uneven, false)!])) expect(p.x).toBeLessThan(23);
    expect(curvatureSubpath([{ x: 1, y: 1 }, { x: 1, y: 1 }], false)).toBeNull();
    expect(curvatureNode([{ x: 1, y: 1 }])).toBeNull();
  });
});

describe('smooth brush', () => {
  // A zigzag of 1-unit teeth.
  const zigzag: PathDataV1 = [{ start: [2, 12], closed: false, segments: Array.from({ length: 20 }, (_, i) =>
    ({ k: 'L' as const, to: [3 + i, i % 2 === 0 ? 11 : 12] as [number, number] })) }];
  const spread = (path: PathDataV1, from: number, to: number): number => {
    const ys = samples(path).filter(p => p.x >= from && p.x <= to).map(p => p.y);
    return Math.max(...ys) - Math.min(...ys);
  };

  it('relaxes what is under the brush and leaves the rest exactly as it was', () => {
    const next = relaxPath(zigzag, [{ x: 10, y: 11.5 }, { x: 14, y: 11.5 }], { radius: 2 })!;
    expect(spread(next, 10.5, 13.5)).toBeLessThan(0.5);
    expect(next[0]!.start).toEqual([2, 12]);
    expect(next[0]!.segments.at(-1)).toEqual(zigzag[0]!.segments.at(-1));
    expect(next[0]!.segments.slice(0, 4)).toEqual(zigzag[0]!.segments.slice(0, 4));
    expect(JSON.stringify(next)).toBe(JSON.stringify(relaxPath(zigzag, [{ x: 10, y: 11.5 }, { x: 14, y: 11.5 }], { radius: 2 })));
  });

  it('relaxes two separate stretches in one drag, also inside one segment', () => {
    const next = relaxPath(zigzag, [{ x: 6, y: 11.5 }, { x: 6, y: 20 }, { x: 16, y: 20 }, { x: 16, y: 11.5 }], { radius: 1.5 })!;
    expect(spread(next, 5.5, 6.5)).toBeLessThan(0.8);
    expect(spread(next, 15.5, 16.5)).toBeLessThan(0.8);
    expect(spread(next, 10, 12)).toBeGreaterThan(0.9);
    const line: PathDataV1 = [{ start: [2, 2], closed: false, segments: [{ k: 'L', to: [22, 2] }] }];
    expect(relaxPath(line, [{ x: 12, y: 2 }], { radius: 2 })).toBeNull();
  });

  it('rounds a corner of a closed path, keeps it closed, and keeps the ends of an open one', () => {
    const square: PathDataV1 = [{ start: [6, 6], closed: true, segments: [{ k: 'L', to: [18, 6] }, { k: 'L', to: [18, 18] }, { k: 'L', to: [6, 18] }] }];
    const next = relaxPath(square, [{ x: 18, y: 6 }], { radius: 3 })!;
    expect(next[0]!.closed).toBe(true);
    expect(distanceTo({ x: 18, y: 6 }, next)).toBeGreaterThan(0.2);
    expect(distanceTo({ x: 6, y: 18 }, next)).toBeLessThan(0.01);
    const all = relaxPath(square, [{ x: 12, y: 12 }], { radius: 20 })!;
    expect(all[0]!.closed).toBe(true);
    expect(distanceTo({ x: 6, y: 6 }, all)).toBeGreaterThan(0.2);
    const bent: PathDataV1 = [{ start: [6, 6], closed: false, segments: [{ k: 'L', to: [12, 12] }, { k: 'L', to: [18, 6] }] }];
    const relaxed = relaxPath(bent, [{ x: 6, y: 6 }, { x: 12, y: 12 }, { x: 18, y: 6 }], { radius: 3 })!;
    expect(relaxed[0]!.start).toEqual([6, 6]);
    expect(relaxed[0]!.segments.at(-1)!.to).toEqual([18, 6]);
    expect(distanceTo({ x: 12, y: 12 }, relaxed)).toBeGreaterThan(0.2);
  });

  it('changes nothing away from the path', () => {
    expect(relaxPath(zigzag, [{ x: 2, y: 22 }], { radius: 2 })).toBeNull();
    expect(relaxPath(zigzag, [], { radius: 2 })).toBeNull();
  });
});

describe('symmetry', () => {
  const stroke = { paint: { kind: 'token' as const, token: 'currentColor' }, width: 2, cap: 'round' as const, join: 'round' as const, miterLimit: 4 };
  const line: SketchNode = { type: 'line', visible: true, locked: false, x1: 2, y1: 3, x2: 8, y2: 5, stroke };

  it('mirrors about the icon centre, the drawn node first', () => {
    expect(symmetryNodes(line, 'vertical', centre)).toMatchObject([{ x1: 2, x2: 8 }, { x1: 22, y1: 3, x2: 16, y2: 5 }]);
    expect(symmetryNodes(line, 'horizontal', centre)).toMatchObject([{ y1: 3 }, { x1: 2, y1: 21, x2: 8, y2: 19 }]);
    expect(symmetryNodes(line, 'both', centre)).toHaveLength(4);
    expect(symmetryNodes(line, 'none', centre)).toEqual([line]);
  });

  it('does not draw a shape twice when it lies across the axis', () => {
    const circle: SketchNode = { type: 'ellipse', visible: true, locked: false, cx: 12.01, cy: 12, rx: 5, ry: 5, stroke };
    expect(symmetryNodes(circle, 'both', centre)).toEqual([circle]);
    const across: SketchNode = { ...line, x1: 4, y1: 6, x2: 20, y2: 6 };
    expect(symmetryNodes(across, 'vertical', centre)).toHaveLength(1);
    expect(symmetryNodes(across, 'both', centre)).toHaveLength(2);
  });

  it('mirrors every node type, and a transform instead of the geometry when there is one', () => {
    const rect: SketchNode = { type: 'rect', visible: true, locked: false, x: 2, y: 3, width: 4, height: 5, rx: 0, ry: 0, stroke };
    expect(mirrorNode(rect, 'vertical', centre)).toMatchObject({ x: 18, y: 3 });
    expect(mirrorNode(rect, 'horizontal', centre)).toMatchObject({ x: 2, y: 16 });
    expect(mirrorNode({ ...rect, transform: [0, 1, -1, 0, 5, 1] }, 'vertical', centre)).toMatchObject({ x: 2, transform: [0, 1, 1, 0, 19, 1] });
    const path = curvatureNode([{ x: 2, y: 2 }, { x: 6, y: 8 }, { x: 4, y: 14 }])!;
    const twice = mirrorNode(mirrorNode(path, 'vertical', centre), 'vertical', centre);
    expect(twice).toEqual(path);
    const poly: SketchNode = { type: 'polyline', visible: true, locked: false, points: [2, 2, 5, 5, 2, 8], closed: false, stroke };
    expect(mirrorNode(poly, 'vertical', centre)).toMatchObject({ points: [22, 2, 19, 5, 22, 8] });
  });
});
