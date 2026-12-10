import { describe, expect, it } from 'vitest';
import { analyseVertices } from './corners.js';
import { planPieces, sequenceStart, tangentParameter } from './merge.js';

/** Regular-ish polygon on a circle of radius r with k vertices, from integer-free rational points (no trigonometry). */
function roundPolygon(k: number, r: number): { x: Float64Array; y: Float64Array } {
  // Rational parametrisation of the circle: ((1 - t^2) / (1 + t^2), 2t / (1 + t^2)), t evenly spread over (-1, 1] per half.
  const x: number[] = []; const y: number[] = [];
  for (let i = 0; i < k; i++) {
    const u = (4 * i) / k - 2; // -2..2 covers the circle once through two half-turns
    const t = u <= 0 ? u + 1 : u - 1;
    const c = (1 - t * t) / (1 + t * t); const s = (2 * t) / (1 + t * t);
    x.push(u <= 0 ? r * c : -r * c); y.push(u <= 0 ? r * s : -r * s);
  }
  return { x: Float64Array.from(x), y: Float64Array.from(y) };
}

describe('curve merging', () => {
  it('finds the tangent parameter of a symmetric cubic', () => {
    const cubic = { x0: -1, y0: 0, x1: -0.5, y1: 0.5, x2: 0.5, y2: 0.5, x3: 1, y3: 0 };
    expect(tangentParameter(cubic, 1, 0)).toBeCloseTo(0.5, 12);
    expect(tangentParameter(cubic, 1, 1)).toBeCloseTo(0, 9);
    expect(tangentParameter(cubic, -1, 0)).toBeUndefined();
  });

  it('starts the sequence after the first corner', () => {
    const shapes = analyseVertices(Float64Array.from([0, 20, 20, 0]), Float64Array.from([0, 0, 20, 20]), 1);
    expect(sequenceStart(shapes)).toBe(1);
  });

  it('joins smooth runs of a round shape into fewer cubics, within tolerance', () => {
    const { x, y } = roundPolygon(24, 40);
    const shapes = analyseVertices(x, y, 1);
    expect(shapes.every(shape => !shape.corner)).toBe(true);
    const single = planPieces(shapes, false, 0.2);
    const merged = planPieces(shapes, true, 0.2);
    expect(single).toHaveLength(24);
    expect(merged.length).toBeLessThan(12);
    expect(merged.length).toBeGreaterThanOrEqual(3);
    // Pieces tile the vertex cycle in order.
    let expected = merged[0]!.kind === 'curve' ? merged[0]!.first : 0;
    for (const piece of merged) {
      if (piece.kind !== 'curve') throw new Error('unexpected corner');
      expect(piece.first).toBe(expected);
      expected = (piece.last + 1) % 24;
    }
    expect(planPieces(shapes, true, 0).length).toBeGreaterThan(merged.length);
  });

  it('never merges across a corner or a change of turning direction', () => {
    const x = Float64Array.from([0, 10, 20, 30, 40, 40, 0]);
    const y = Float64Array.from([0, 3, 4, 3, 0, 40, 40]);
    const shapes = analyseVertices(x, y, 1);
    for (const piece of planPieces(shapes, true, 10)) {
      if (piece.kind !== 'curve' || piece.first === piece.last) continue;
      for (let v = piece.first; v !== piece.last; v = (v + 1) % shapes.length) {
        expect(shapes[v]!.corner).toBe(false);
        expect(shapes[v]!.turn).toBe(shapes[piece.first]!.turn);
      }
    }
  });
});
