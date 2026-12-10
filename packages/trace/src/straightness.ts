// Stage 3a, straight runs (Selinger 2003, section 2.2.1). For every vertex i of a closed loop, the longest run v_i..v_(i+m)
// (cyclic) that is straight: it does not use all four step directions, and some line segment passes within max-distance 1/2
// of every vertex.
//
// The paper states that, for runs missing a direction, straightness is a property of triples: the run is straight iff for
// every i < j < k the line through v_i and v_k passes within max-distance 1 of v_j. This module turns that into an O(n * m)
// scan of its own design:
//   * Runs are computed from the last unrolled start backwards. A run starting at s is straight iff the run starting at s+1
//     with the same end is straight (all triples with i > s) and every triple with i = s holds, so reach(s) <= reach(s+1).
//   * For fixed s, the triples (s, j, k) say: the direction u = v_k - v_s points into the cone of directions from v_s that
//     meet the square of half-side 1 around v_j. Those cones (each narrower than a half-turn, all containing the current u)
//     are intersected into one cone held as two integer edge vectors, so each new end costs O(1) with exact integer cross
//     products.
import { stepBit } from './boundary.js';

const ALL_STEPS = 15;

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

/** reach[i] = the largest m (1 <= m <= n-1) such that the cyclic run v_i..v_(i+m) is straight. */
export function straightReach(xs: Int32Array, ys: Int32Array): Int32Array {
  const n = xs.length;
  const total = 2 * n;
  const at = (k: number): number => (k >= n ? k - n : k);
  const end = new Int32Array(total);
  end[total - 1] = total - 1;
  for (let s = total - 2; s >= 0; s--) {
    const limit = Math.min(end[s + 1]!, s + n - 1);
    const sx = xs[at(s)]!;
    const sy = ys[at(s)]!;
    let steps = 0;
    let constrained = false;
    let loX = 0; let loY = 0; let hiX = 0; let hiY = 0;
    let last = s;
    for (let e = s + 1; e <= limit; e++) {
      const ex = xs[at(e)]!;
      const ey = ys[at(e)]!;
      steps |= stepBit(ex - xs[at(e - 1)]!, ey - ys[at(e - 1)]!);
      if (steps === ALL_STEPS) break;
      const ux = ex - sx;
      const uy = ey - sy;
      if (constrained && (cross(loX, loY, ux, uy) < 0 || cross(ux, uy, hiX, hiY) < 0)) break;
      last = e;
      if (Math.max(Math.abs(ux), Math.abs(uy)) <= 1) continue; // v_s is inside the square: no constraint
      // Corners of the square of half-side 1 around v_e, relative to v_s; keep the two extreme directions.
      let aX = ux - 1; let aY = uy - 1;
      let bX = aX; let bY = aY;
      for (let corner = 1; corner < 4; corner++) {
        const cX = ux + (corner === 1 || corner === 2 ? 1 : -1);
        const cY = uy + (corner >= 2 ? 1 : -1);
        if (cross(aX, aY, cX, cY) < 0) { aX = cX; aY = cY; }
        if (cross(bX, bY, cX, cY) > 0) { bX = cX; bY = cY; }
      }
      if (!constrained) { loX = aX; loY = aY; hiX = bX; hiY = bY; constrained = true; continue; }
      if (cross(loX, loY, aX, aY) > 0) { loX = aX; loY = aY; }
      if (cross(hiX, hiY, bX, bY) < 0) { hiX = bX; hiY = bY; }
    }
    end[s] = last;
  }
  const reach = new Int32Array(n);
  for (let i = 0; i < n; i++) reach[i] = end[i]! - i;
  return reach;
}
