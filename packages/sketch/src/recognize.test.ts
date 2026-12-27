import { describe, expect, it } from 'vitest';
import { resample } from './input.js';
import {
  arcCubics, areaMoments, confidenceOf, shapeSize, fitArc, fitCircleAlgebraic, fitEllipses, fitLine, fitPolygon, fitPolyline, fitRect, quarterTurnOrientation, snapDirection,
} from './recognize.js';
import { bezierPoint } from './fit.js';
import { cosPoly, prng, sinPoly } from './test-recordings.js';
import type { Point } from './types.js';
import { dist } from './vec.js';

const nearestIndex = (points: readonly Point[], target: Point): number =>
  points.reduce((best, p, i) => (dist(p, target) < dist(points[best]!, target) ? i : best), 0);
const ellipse = (cx: number, cy: number, rx: number, ry: number, n = 240): Point[] =>
  Array.from({ length: n }, (_, i) => ({ x: cx + rx * cosPoly((2 * Math.PI * i) / n), y: cy + ry * sinPoly((2 * Math.PI * i) / n) }));

describe('line fit and angle snapping', () => {
  it('measures the largest sideways deviation relative to the length', () => {
    const line = fitLine([{ x: 0, y: 0 }, { x: 5, y: 0.5 }, { x: 10, y: 0 }])!;
    expect(line.ratio).toBeGreaterThan(0.03);
    expect(line.a.x).toBeCloseTo(0, 9);
    expect(line.b.x).toBeCloseTo(10, 9);
  });

  it('a stroke that doubles back is never a line', () => {
    expect(fitLine([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 4, y: 0.01 }])!.ratio).toBe(Infinity);
  });

  it('snaps to horizontal, vertical and 45° within the tolerance only', () => {
    expect(snapDirection({ x: 0.995, y: 0.0998 }, 0.14, true)).toEqual({ dir: { x: 1, y: 0 }, snapped: 'horizontal' });
    expect(snapDirection({ x: -0.05, y: -0.99875 }, 0.14, true).snapped).toBe('vertical');
    expect(snapDirection({ x: 0.74, y: -0.6726 }, 0.14, true)).toEqual({ dir: { x: Math.SQRT1_2, y: -Math.SQRT1_2 }, snapped: 'diagonal' });
    expect(snapDirection({ x: 0.866, y: 0.5 }, 0.14, true).snapped).toBeNull();
  });
});

describe('circles, arcs and ellipses', () => {
  it('fits an exact circle algebraically', () => {
    const fit = fitCircleAlgebraic(ellipse(10, 11, 6, 6, 40).slice(0, 15))!;
    expect(fit.centre.x).toBeCloseTo(10, 9);
    expect(fit.centre.y).toBeCloseTo(11, 9);
    expect(fit.r).toBeCloseTo(6, 9);
  });

  it('builds quarter-turn cubic pieces that stay on the circle', () => {
    const c = { x: 12, y: 12 };
    const cubics = arcCubics(c, 5, { x: 17, y: 12 }, { x: 7, y: 12 + 1e-12 }, { x: 12, y: 7 });
    expect(cubics.length).toBeGreaterThanOrEqual(3);
    for (const piece of cubics) for (let i = 0; i <= 20; i++) expect(Math.abs(dist(bezierPoint(piece, i / 20), c) - 5)).toBeLessThan(0.002);
  });

  it('recognises an arc and rejects a straight or wavy stroke', () => {
    const arc = resample(ellipse(12, 12, 7, 7, 400).slice(200, 330), 0.2);
    expect(fitArc(arc)).toMatchObject({ kind: 'arc' });
    expect(fitArc(resample([{ x: 0, y: 0 }, { x: 10, y: 0.2 }], 0.2))).toBeNull();
    const wave = Array.from({ length: 100 }, (_, i) => ({ x: i * 0.15, y: sinPoly(i * 0.15) }));
    const waveFit = fitArc(wave);
    expect(waveFit === null || confidenceOf(waveFit, shapeSize(wave)) < 0.5).toBe(true);
  });

  it('area moments of a rectangle give its area, centroid and w²/12', () => {
    const m = areaMoments([{ x: 2, y: 4 }, { x: 8, y: 4 }, { x: 8, y: 6 }, { x: 2, y: 6 }])!;
    expect(m.area).toBeCloseTo(12, 12);
    expect(m.centre).toEqual({ x: 5, y: 5 });
    expect(m.xx).toBeCloseTo(3, 12); // 6² / 12
    expect(m.yy).toBeCloseTo(1 / 3, 12);
    expect(m.xy).toBeCloseTo(0, 12);
  });

  it('recovers an ellipse’s radii from its area moments, and a round one is a circle only', () => {
    const fits = fitEllipses(ellipse(12, 12, 8, 4), 0.14);
    const e = fits.find(f => f.kind === 'ellipse')!;
    expect(e.rx).toBeCloseTo(8, 2);
    expect(e.ry).toBeCloseTo(4, 2);
    expect(e.aligned).toBe(true);
    expect(fitEllipses(ellipse(12, 12, 7, 6.8), 0.14).map(f => f.kind)).toEqual(['circle']);
  });
});

describe('rectangles and polygons', () => {
  it('finds the orientation of a rotated square modulo a quarter turn', () => {
    const s = 0.6; const c = 0.8; // a square turned by about 36.87°
    const square = [{ x: 0, y: 0 }, { x: 10 * c, y: 10 * s }, { x: 10 * c - 10 * s, y: 10 * s + 10 * c }, { x: -10 * s, y: 10 * c }];
    const { dir, strength } = quarterTurnOrientation(square);
    expect(strength).toBeCloseTo(1, 9);
    // 36.87° is the same as −53.13° modulo 90°, in (−45°, 45°].
    expect(dir.x).toBeCloseTo(c, 9);
    expect(dir.y).toBeCloseTo(s, 9);
  });

  it('a rounded rectangle takes the set roundness when it fits about as well', () => {
    const outline: Point[] = [];
    const r = 2.2;
    const corner = (cx: number, cy: number, from: number): void => { for (let k = 0; k <= 10; k++) outline.push({ x: cx + r * cosPoly(from + (Math.PI / 2) * (k / 10)), y: cy + r * sinPoly(from + (Math.PI / 2) * (k / 10)) }); };
    corner(18 - r, 6 + r, -Math.PI / 2); corner(18 - r, 18 - r, 0); corner(6 + r, 18 - r, Math.PI / 2); corner(6 + r, 6 + r, Math.PI);
    const ring = resample([...outline, outline[0]!], 0.2).slice(0, -1);
    const fit = fitRect(ring, [{ x: 6, y: 6 }, { x: 18, y: 6 }, { x: 18, y: 18 }, { x: 6, y: 18 }], 2, 0.14)!;
    expect(fit.kind).toBe('roundedRect');
    expect(fit.radius).toBe(2);
    expect(Math.abs(fit.hw - 6)).toBeLessThan(0.1);
  });

  it('a triangle needs its vertices at corners; a smooth loop is never a polygon', () => {
    const tri = resample([{ x: 12, y: 4 }, { x: 20, y: 18 }, { x: 4, y: 18 }, { x: 12, y: 4 }], 0.2).slice(0, -1);
    const corners = [0, nearestIndex(tri, { x: 20, y: 18 }), nearestIndex(tri, { x: 4, y: 18 })];
    expect(fitPolygon(tri, corners, 0.6, 1.2, 0.14)).toMatchObject({ kind: 'triangle' });
    expect(fitPolygon(tri, [], 0.6, 1.2, 0.14)).toBeNull();
  });

  it('an open polyline needs straight pieces', () => {
    const random = prng(5);
    const zig = resample([{ x: 4, y: 12 }, { x: 10, y: 18 }, { x: 20, y: 6 }], 0.2).map(p => ({ x: p.x + (random() - 0.5) * 0.05, y: p.y }));
    const corner = nearestIndex(zig, { x: 10, y: 18 });
    const fit = fitPolyline(zig, [corner], 0.35, 0.14)!;
    expect(fit.vertices).toHaveLength(3);
    expect(dist(fit.vertices[1]!, { x: 10, y: 18 })).toBeLessThan(0.1);
  });
});
