import { describe, expect, it } from 'vitest';
import { extractLoops } from './boundary.js';
import { loopMoments } from './moments.js';
import { optimalPolygon, segmentLimits, segmentPenalty } from './polygon.js';
import { straightReach } from './straightness.js';
import { maskOf, randomMask } from './test-fixtures.js';

/** Penalty straight from the definition: chord length times the RMS distance of the covered vertices from the chord. */
function directPenalty(xs: Int32Array, ys: Int32Array, first: number, length: number): number {
  const n = xs.length;
  const ax = xs[first % n]!; const ay = ys[first % n]!;
  const bx = xs[(first + length) % n]!; const by = ys[(first + length) % n]!;
  const chord = Math.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay));
  let sum = 0;
  for (let k = first; k <= first + length; k++) {
    const distance = ((bx - ax) * (ys[k % n]! - ay) - (by - ay) * (xs[k % n]! - ax)) / chord;
    sum += distance * distance;
  }
  return chord * Math.sqrt(sum / (length + 1));
}

/** Exhaustive reference: best (segments, penalty) cycle over every start vertex. */
function referenceOptimum(xs: Int32Array, ys: Int32Array, limits: Int32Array): { count: number; penalty: number } {
  const n = xs.length;
  let best = { count: Infinity, penalty: Infinity };
  for (let start = 0; start < n; start++) {
    const count = new Array<number>(n + 1).fill(Infinity);
    const penalty = new Array<number>(n + 1).fill(Infinity);
    count[0] = 0; penalty[0] = 0;
    for (let offset = 0; offset < n; offset++) {
      for (let length = 1; length <= limits[(start + offset) % n]! && offset + length <= n; length++) {
        const c = count[offset]! + 1;
        const p = penalty[offset]! + directPenalty(xs, ys, (start + offset) % n, length);
        if (c < count[offset + length]! || (c === count[offset + length]! && p < penalty[offset + length]!)) {
          count[offset + length] = c; penalty[offset + length] = p;
        }
      }
    }
    if (count[n]! < best.count || (count[n] === best.count && penalty[n]! < best.penalty - 1e-9)) best = { count: count[n]!, penalty: penalty[n]! };
  }
  return best;
}

function polygonCost(xs: Int32Array, ys: Int32Array, vertices: Int32Array): number {
  let total = 0;
  for (let k = 0; k < vertices.length; k++) {
    const first = vertices[k]!;
    const next = k + 1 < vertices.length ? vertices[k + 1]! : vertices[0]! + xs.length;
    total += directPenalty(xs, ys, first, next - first);
  }
  return total;
}

describe('optimal polygon', () => {
  it('computes the closed-form penalty equal to the definition', () => {
    const [loop] = extractLoops(randomMask(7, 12, 12, 0.6), 'minority', 0);
    const moments = loopMoments(loop!.xs, loop!.ys);
    const limits = segmentLimits(straightReach(loop!.xs, loop!.ys));
    for (let i = 0; i < loop!.xs.length; i++) {
      for (let length = 1; length <= limits[i]!; length++) {
        expect(segmentPenalty(moments, loop!.xs, loop!.ys, i, length)).toBeCloseTo(directPenalty(loop!.xs, loop!.ys, i, length), 9);
      }
    }
  });

  it('reduces a rectangle to its four corners', () => {
    const [loop] = extractLoops(maskOf(['......', '.####.', '.####.', '......']), 'minority', 0);
    const vertices = optimalPolygon(loop!.xs, loop!.ys, straightReach(loop!.xs, loop!.ys));
    expect(Array.from(vertices).map(i => [loop!.xs[i], loop!.ys[i]])).toEqual([[1, 1], [5, 1], [5, 3], [1, 3]]);
  });

  it('allows only segments whose one-vertex extension is straight, and at most n - 3 steps', () => {
    const [loop] = extractLoops(maskOf(['#']), 'minority', 0);
    expect(Array.from(segmentLimits(straightReach(loop!.xs, loop!.ys)))).toEqual([1, 1, 1, 1]);
  });

  it('finds the same optimum as an exhaustive search on random blobs', () => {
    let compared = 0;
    for (let seed = 100; seed < 130; seed++) {
      for (const loop of extractLoops(randomMask(seed, 10, 10, 0.6), 'minority', 0)) {
        const reach = straightReach(loop.xs, loop.ys);
        const vertices = optimalPolygon(loop.xs, loop.ys, reach);
        const reference = referenceOptimum(loop.xs, loop.ys, segmentLimits(reach));
        expect(vertices.length, `seed ${seed}`).toBe(reference.count);
        expect(polygonCost(loop.xs, loop.ys, vertices)).toBeCloseTo(reference.penalty, 6);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(50);
  });
});
