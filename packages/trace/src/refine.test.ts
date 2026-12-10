import { describe, expect, it } from 'vitest';
import { extractLoops } from './boundary.js';
import { loopMoments } from './moments.js';
import { optimalPolygon } from './polygon.js';
import { closestInSquare, fitLine, refineVertices } from './refine.js';
import { straightReach } from './straightness.js';
import { maskOf } from './test-fixtures.js';

const line = (nx: number, ny: number, offset: number): { nx: number; ny: number; offset: number } => {
  const length = Math.sqrt(nx * nx + ny * ny);
  return { nx: nx / length, ny: ny / length, offset: offset / length };
};

describe('vertex adjustment', () => {
  it('fits the least-squares line through collinear vertices', () => {
    const xs = Int32Array.from([0, 1, 2, 3, 3, 0]);
    const ys = Int32Array.from([2, 2, 2, 2, 5, 5]);
    const fitted = fitLine(loopMoments(xs, ys), xs, ys, 0, 3);
    expect(Math.abs(fitted.ny)).toBeCloseTo(1, 12);
    expect(fitted.offset * fitted.ny).toBeCloseTo(2, 12);
  });

  it('moves to the intersection of the two lines when it is inside the square', () => {
    const p = closestInSquare(line(1, 0, 10.2), line(0, 1, 4.3), 10, 4);
    expect(p.x).toBeCloseTo(10.2, 12);
    expect(p.y).toBeCloseTo(4.3, 12);
  });

  it('stays on the square boundary when the intersection is outside', () => {
    const p = closestInSquare(line(1, 0, 13), line(0, 1, 4.25), 10, 4);
    expect(p.x).toBeCloseTo(10.5, 12);
    expect(p.y).toBeCloseTo(4.25, 12);
    // Parallel lines: the minimiser is unique only with the pull towards the lattice vertex.
    const q = closestInSquare(line(0, 1, 4.25), line(0, 1, 4.25), 10, 4);
    expect(q.x).toBeCloseTo(10, 6);
    expect(q.y).toBeCloseTo(4.25, 3);
  });

  it('keeps the corners of an axis-aligned rectangle exactly', () => {
    const [loop] = extractLoops(maskOf(['......', '.####.', '.####.', '......']), 'minority', 0);
    const vertices = optimalPolygon(loop!.xs, loop!.ys, straightReach(loop!.xs, loop!.ys));
    const refined = refineVertices(loop!.xs, loop!.ys, vertices);
    expect(Array.from(refined.x)).toEqual([1, 5, 5, 1]);
    expect(Array.from(refined.y)).toEqual([1, 1, 3, 3]);
  });
});
