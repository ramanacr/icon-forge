import { describe, expect, it } from 'vitest';
import { cosOfGrowth, detectClosure, detectCorners, trimHooks } from './corners.js';
import { resample } from './input.js';
import { cosPoly, sinPoly } from './test-recordings.js';
import type { Point } from './types.js';
import { dist } from './vec.js';

const round = (p: Point): Point => ({ x: Math.round(p.x * 1e6) / 1e6, y: Math.round(p.y * 1e6) / 1e6 });
const arc = (cx: number, cy: number, r: number, from: number, sweep: number, n = 200): Point[] =>
  Array.from({ length: n + 1 }, (_, i) => ({ x: cx + r * cosPoly(from + (sweep * i) / n), y: cy + r * sinPoly(from + (sweep * i) / n) }));

describe('corner detection', () => {
  it('finds the four corners of a closed square and none on a circle', () => {
    const square = resample([{ x: 4, y: 4 }, { x: 20, y: 4 }, { x: 20, y: 20 }, { x: 4, y: 20 }, { x: 4, y: 4 }], 0.2).slice(0, -1);
    const corners = detectCorners(square, 4, 0.8, true);
    expect(corners.map(i => round(square[i]!))).toEqual([{ x: 4, y: 4 }, { x: 20, y: 4 }, { x: 20, y: 20 }, { x: 4, y: 20 }]);
    const circle = resample(arc(12, 12, 8, 0, 2 * Math.PI), 0.2).slice(0, -1);
    expect(detectCorners(circle, 4, 0.8, true)).toEqual([]);
  });

  it('finds the bend of an open L', () => {
    const l = resample([{ x: 4, y: 4 }, { x: 4, y: 16 }, { x: 16, y: 16 }], 0.2);
    expect(detectCorners(l, 4, 0.8, false).map(i => round(l[i]!))).toEqual([{ x: 4, y: 16 }]);
  });

  it('trims a short flick at either end of an open stroke', () => {
    const hooked = resample([{ x: 3.6, y: 4.2 }, { x: 4, y: 4 }, { x: 4, y: 16 }, { x: 4.4, y: 16 }], 0.2);
    const trimmed = trimHooks(hooked, 4, 0.8);
    expect(dist(trimmed[0]!, { x: 4, y: 4 })).toBeLessThan(0.1);
    expect(dist(trimmed[trimmed.length - 1]!, { x: 4, y: 16 })).toBeLessThan(0.1);
    expect(detectCorners(trimmed, 4, 0.8, false)).toEqual([]);
    const straight = resample([{ x: 4, y: 4 }, { x: 4, y: 16 }], 0.2);
    expect(trimHooks(straight, 4, 0.8)).toEqual(straight);
  });

  it('a tight smooth bend is not a corner (the turn is not concentrated)', () => {
    // Radius 1.6: turns about 57° over the 0.8 support, but about twice that over twice the support.
    const withTails = [{ x: 8.4, y: 16 }, ...arc(10, 10, 1.6, Math.PI, Math.PI, 100), { x: 11.6, y: 16 }];
    expect(detectCorners(resample(withTails, 0.2), 4, 0.8, false)).toEqual([]);
  });

  it('cos(1.375 θ) from cos θ with half-angle identities only', () => {
    for (const theta of [0, 0.3, 1, 1.5, 2, 2.2]) {
      expect(cosOfGrowth(cosPoly(theta))).toBeCloseTo(cosPoly(1.375 * theta), 9);
    }
    expect(cosOfGrowth(cosPoly(2.5))).toBe(-1);
  });
});

describe('closed-stroke detection', () => {
  const loop = (gap: number): Point[] => resample(arc(12, 12, 7, 0, 2 * Math.PI - gap), 0.2);

  it('closes a loop whose end stops short of the start, and leaves a wide gap open', () => {
    expect(detectClosure(loop(0.15), 1.5)).not.toBeNull();
    expect(detectClosure(loop(0.6), 1.5)).toBeNull();
  });

  it('trims an overshoot past the start', () => {
    const over = resample(arc(12, 12, 7, 0, 2 * Math.PI + 0.5), 0.2);
    const ring = detectClosure(over, 1.5)!;
    expect(ring.length).toBeLessThan(over.length - 10);
    const first = ring[0]!; const last = ring[ring.length - 1]!;
    expect(dist(first, last)).toBeLessThan(0.4);
  });

  it('a short stroke never closes', () => {
    expect(detectClosure(resample(arc(12, 12, 0.5, 0, 2 * Math.PI - 0.1), 0.2), 1.5)).toBeNull();
  });
});
