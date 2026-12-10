import { describe, expect, it } from 'vitest';
import { analyseVertices, smoothingAlpha } from './corners.js';

describe('corner analysis and smoothing', () => {
  it('derives alpha from the unit square around the vertex', () => {
    // Right angle with edge midpoints 10 away: h = 5 sqrt 2, s = sqrt 2 / 2, gamma = 0.9, alpha = 1.2.
    expect(smoothingAlpha(-10, 0, 0, 0, 0, 10)).toBeCloseTo(1.2, 12);
    // Same angle with midpoints 1 away: the square reaches past the chord, alpha clamps at 0.
    expect(smoothingAlpha(-1, 0, 0, 0, 0, 1)).toBe(0);
    expect(smoothingAlpha(-5, 0, 0, 0, 5, 0)).toBe(0);
  });

  it('marks corners at or above the threshold and clamps curve alpha to 0.55..1', () => {
    const x = Float64Array.from([0, 20, 20, 0]);
    const y = Float64Array.from([0, 0, 20, 20]);
    expect(analyseVertices(x, y, 1).every(shape => shape.corner)).toBe(true);
    const rounded = analyseVertices(x, y, 4 / 3 + 0.01);
    expect(rounded.every(shape => !shape.corner && shape.curveAlpha === 1)).toBe(true);
    const octagon = analyseVertices(Float64Array.from([2, 4, 6, 6, 4, 2, 0, 0]), Float64Array.from([0, 0, 2, 4, 6, 6, 4, 2]), 1);
    expect(octagon.every(shape => !shape.corner && shape.curveAlpha === 0.55 && shape.turn === 1)).toBe(true);
    expect(analyseVertices(x, y, 0).every(shape => shape.corner)).toBe(true);
  });

  it('puts the cubic between the edge midpoints, tangent to the polygon', () => {
    const [shape] = analyseVertices(Float64Array.from([0, 4, 0]), Float64Array.from([0, 0, 4]), 2);
    expect([shape!.fromX, shape!.fromY, shape!.toX, shape!.toY]).toEqual([0, 2, 2, 0]);
  });
});
