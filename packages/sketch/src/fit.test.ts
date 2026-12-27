import { describe, expect, it } from 'vitest';
import { bezierPoint, endTangent, fitCubics, startTangent, type Cubic } from './fit.js';
import { resample } from './input.js';
import { cosPoly, prng, sinPoly } from './test-recordings.js';
import type { Point } from './types.js';
import { cross, dist, dot, segmentDistance, sub, unit } from './vec.js';

/** Distance from p to the fitted curve (dense flattening). */
function curveDistance(p: Point, cubics: readonly Cubic[]): number {
  let best = Infinity;
  for (const c of cubics) {
    let prev = c.p0;
    for (let i = 1; i <= 64; i++) { const q = bezierPoint(c, i / 64); best = Math.min(best, segmentDistance(p, prev, q)); prev = q; }
  }
  return best;
}

function fit(points: Point[], tolerance: number): Cubic[] {
  const out: Cubic[] = [];
  const last = points.length - 1;
  fitCubics(points, 0, last, startTangent(points, 0, last, 0.6), endTangent(points, 0, last, 0.6), tolerance, out);
  return out;
}

describe('Schneider cubic fitting', () => {
  it('recovers a single cubic from points sampled on one', () => {
    const source: Cubic = { p0: { x: 2, y: 20 }, p1: { x: 4, y: 4 }, p2: { x: 16, y: 4 }, p3: { x: 22, y: 18 } };
    const points = resample(Array.from({ length: 400 }, (_, i) => bezierPoint(source, i / 399)), 0.2);
    const cubics = fit(points, 0.1);
    expect(cubics.length).toBeLessThanOrEqual(2);
    for (const p of points) expect(curveDistance(p, cubics)).toBeLessThan(0.1);
  });

  it('keeps every point within the tolerance and joins pieces with G1 continuity', () => {
    const random = prng(3);
    const raw = Array.from({ length: 300 }, (_, i) => {
      const a = (i / 299) * 1.8 * Math.PI;
      return { x: 12 + (8 - 3 * (i / 299)) * cosPoly(a) + (random() - 0.5) * 0.02, y: 12 + (8 - 3 * (i / 299)) * sinPoly(a) };
    });
    const points = resample(raw, 0.2);
    const cubics = fit(points, 0.1);
    expect(cubics.length).toBeGreaterThan(1);
    for (const p of points) expect(curveDistance(p, cubics)).toBeLessThan(0.1 + 0.02);
    for (let i = 1; i < cubics.length; i++) {
      const before = unit(sub(cubics[i - 1]!.p3, cubics[i - 1]!.p2));
      const after = unit(sub(cubics[i]!.p1, cubics[i]!.p0));
      expect(cubics[i]!.p0).toEqual(cubics[i - 1]!.p3);
      expect(Math.abs(cross(before, after))).toBeLessThan(1e-9);
      expect(dot(before, after)).toBeGreaterThan(0);
    }
  });

  it('end tangents look past the first neighbour', () => {
    const points = [{ x: 0, y: 0 }, { x: 0.1, y: 0.1 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }];
    expect(startTangent(points, 0, 4, 0.6)).toEqual({ x: 1, y: 0 });
    expect(dist(endTangent(points, 0, 4, 0.6), { x: -1, y: 0 })).toBeLessThan(1e-12);
  });
});
