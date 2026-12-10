import { describe, expect, it } from 'vitest';
import { extractLoops } from './boundary.js';
import { straightReach } from './straightness.js';
import { randomMask } from './test-fixtures.js';

/** Reference straightness straight from the paper's definitions: no four directions, and the triple condition. */
function referenceReach(xs: Int32Array, ys: Int32Array): number[] {
  const n = xs.length;
  const X = (k: number): number => xs[k % n]!;
  const Y = (k: number): number => ys[k % n]!;
  const lineMeetsSquare = (a: number, b: number, c: number): boolean => {
    const ux = X(c) - X(a); const uy = Y(c) - Y(a);
    let negative = false; let positive = false;
    for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      const side = ux * (Y(b) + dy - Y(a)) - uy * (X(b) + dx - X(a));
      if (side <= 0) negative = true;
      if (side >= 0) positive = true;
    }
    return negative && positive;
  };
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    let directions = 0;
    let best = 0;
    for (let m = 1; m <= n - 1; m++) {
      const c = i + m;
      const dx = X(c) - X(c - 1); const dy = Y(c) - Y(c - 1);
      directions |= dx > 0 ? 1 : dx < 0 ? 2 : dy > 0 ? 4 : 8;
      if (directions === 15) break;
      let ok = true;
      for (let a = i; a < c && ok; a++) for (let b = a + 1; b < c && ok; b++) ok = lineMeetsSquare(a, b, c);
      if (!ok) break;
      best = m;
    }
    out.push(best);
  }
  return out;
}

describe('straight runs', () => {
  it('follows the edges of a rectangle and stops one step past each corner', () => {
    const [loop] = extractLoops({ width: 6, height: 4, bits: new Uint8Array(24).fill(1) }, 'minority', 0);
    const reach = straightReach(loop!.xs, loop!.ys);
    // From the top-left corner the run covers at least the whole top edge.
    expect(reach[0]).toBeGreaterThanOrEqual(6);
    expect(Math.min(...reach)).toBeGreaterThanOrEqual(3);
    expect(Array.from(reach)).toEqual(referenceReach(loop!.xs, loop!.ys));
  });

  it('matches the reference definition on random blobs', () => {
    let compared = 0;
    for (let seed = 1; seed <= 40; seed++) {
      for (const loop of extractLoops(randomMask(seed, 9, 9, 0.55), 'minority', 0)) {
        expect(Array.from(straightReach(loop.xs, loop.ys)), `seed ${seed}`).toEqual(referenceReach(loop.xs, loop.ys));
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(100);
  });

  it('accepts long digital lines of any slope', () => {
    // A thin parallelogram whose long sides have slope 2/7.
    const width = 60; const height = 24;
    const bits = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const line = (2 * (x + 0.5)) / 7 + 2;
      if (y + 0.5 > line && y + 0.5 < line + 4) bits[y * width + x] = 1;
    }
    const [loop] = extractLoops({ width, height, bits }, 'minority', 0);
    expect(Math.max(...straightReach(loop!.xs, loop!.ys))).toBeGreaterThan(60);
  });
});
