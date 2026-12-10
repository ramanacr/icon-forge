// Stage 3b, optimal polygon (Selinger 2003, sections 2.2.2 to 2.2.4). A segment i -> j is allowed when j - i <= n - 3 and the
// run v_(i-1)..v_(j+1) is straight. Among closed polygons made of allowed segments, pick the one with the fewest segments, then
// the smallest total penalty, where a segment's penalty is |v_j - v_i| times the RMS distance of v_i..v_j from the chord.
import { loopMoments, runMeans, type LoopMoments } from './moments.js';

/** Longest allowed segment length from each vertex: min(reach[i-1] - 2, n - 3). */
export function segmentLimits(reach: Int32Array): Int32Array {
  const n = reach.length;
  const limits = new Int32Array(n);
  for (let i = 0; i < n; i++) limits[i] = Math.max(1, Math.min(reach[i === 0 ? n - 1 : i - 1]! - 2, n - 3));
  return limits;
}

/**
 * Penalty of the segment from vertex `first` spanning `length` steps (unrolled indices). Derivation: with chord direction
 * (dx, dy) and midpoint m, the squared distance of v_k from the chord times |chord|^2 is (dx (y_k - m_y) - dy (x_k - m_x))^2;
 * its mean expands into the central second moments about m, so the penalty is sqrt(dx^2 c - 2 dx dy b + dy^2 a).
 */
export function segmentPenalty(moments: LoopMoments, xs: Int32Array, ys: Int32Array, first: number, length: number): number {
  const n = moments.size;
  const last = first + length;
  const ix = xs[first % n]! - moments.originX; const iy = ys[first % n]! - moments.originY;
  const jx = xs[last % n]! - moments.originX; const jy = ys[last % n]! - moments.originY;
  const means = runMeans(moments, first, last);
  const mx = (ix + jx) / 2;
  const my = (iy + jy) / 2;
  const dx = jx - ix;
  const dy = jy - iy;
  const a = means.xx - 2 * mx * means.x + mx * mx;
  const b = means.xy - mx * means.y - my * means.x + mx * my;
  const c = means.yy - 2 * my * means.y + my * my;
  const squared = dx * dx * c - 2 * dx * dy * b + dy * dy * a;
  return squared > 0 ? Math.sqrt(squared) : 0;
}

/**
 * Indices (ascending, in 0..n-1) of the optimal polygon's vertices.
 *
 * Search: every polygon either has a vertex at a cut index t or has one segment jumping over t, which then starts at one of
 * the vertices i before t whose longest segment passes t. The cut with the fewest such candidates is chosen, and a forward
 * shortest-path pass over the unrolled loop runs from each candidate to its copy n steps later. Comparisons are
 * lexicographic on (segments, penalty) with strict improvement only, so ties keep the first path found.
 */
export function optimalPolygon(xs: Int32Array, ys: Int32Array, reach: Int32Array): Int32Array {
  const n = xs.length;
  const limits = segmentLimits(reach);
  const moments = loopMoments(xs, ys);
  // Count, for every cut t, the vertices whose segments can jump over it (difference array over the doubled range).
  const jumps = new Int32Array(2 * n + 1);
  for (let i = 0; i < n; i++) { jumps[i + 1]! += 1; jumps[i + limits[i]!]! -= 1; }
  let bestCut = 0;
  let bestCount = Infinity;
  const running = new Int32Array(n);
  for (let t = 0, sum = 0; t < 2 * n; t++) { sum += jumps[t]!; running[t % n]! += sum; }
  for (let t = 0; t < n; t++) if (running[t]! < bestCount) { bestCount = running[t]!; bestCut = t; }
  const candidates: number[] = [bestCut];
  for (let back = 1; back < n; back++) {
    const i = (bestCut - back + n) % n;
    if (limits[i]! > back) candidates.push(i);
  }
  let best: { count: number; penalty: number; vertices: number[] } | undefined;
  const count = new Float64Array(n + 1);
  const penalty = new Float64Array(n + 1);
  const previous = new Int32Array(n + 1);
  for (const start of candidates) {
    count.fill(Infinity); penalty.fill(Infinity); previous.fill(-1);
    count[0] = 0; penalty[0] = 0;
    for (let offset = 0; offset < n; offset++) {
      if (count[offset] === Infinity) continue;
      const vertex = start + offset;
      const limit = limits[vertex % n]!;
      for (let length = 1; length <= limit && offset + length <= n; length++) {
        const target = offset + length;
        const nextCount = count[offset]! + 1;
        const nextPenalty = penalty[offset]! + segmentPenalty(moments, xs, ys, vertex % n, length);
        if (nextCount < count[target]! || (nextCount === count[target]! && nextPenalty < penalty[target]!)) {
          count[target] = nextCount; penalty[target] = nextPenalty; previous[target] = offset;
        }
      }
    }
    if (count[n] === Infinity) continue;
    if (best && !(count[n]! < best.count || (count[n] === best.count && penalty[n]! < best.penalty))) continue;
    const vertices: number[] = [];
    for (let offset = previous[n]!; offset > 0; offset = previous[offset]!) vertices.push((start + offset) % n);
    vertices.push(start % n);
    best = { count: count[n]!, penalty: penalty[n]!, vertices };
  }
  if (!best) throw new Error('trace.internal: no polygon');
  return Int32Array.from(best.vertices.sort((p, q) => p - q));
}
