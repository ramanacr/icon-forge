// Stage 4: polyline simplification after Ramer (1972) and Douglas and Peucker (1973), with an explicit stack.
import type { Point } from './types.js';
import { segmentDistance } from './vec.js';

/** Indices of the points kept by Ramer–Douglas–Peucker with tolerance `epsilon` on `points[first..last]` (both kept). */
export function rdpIndices(points: readonly Point[], epsilon: number, first = 0, last = points.length - 1): number[] {
  if (last <= first) return [first];
  const keep = new Uint8Array(points.length);
  keep[first] = 1;
  keep[last] = 1;
  const stack: [number, number][] = [[first, last]];
  while (stack.length > 0) {
    const [a, b] = stack.pop()!;
    let worst = -1;
    let worstDistance = epsilon;
    for (let i = a + 1; i < b; i++) {
      const d = segmentDistance(points[i]!, points[a]!, points[b]!);
      if (d > worstDistance) { worstDistance = d; worst = i; }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  const out: number[] = [];
  for (let i = first; i <= last; i++) if (keep[i]) out.push(i);
  return out;
}

/** Simplify an open polyline. */
export function rdp(points: readonly Point[], epsilon: number): Point[] {
  return rdpIndices(points, epsilon).map(i => points[i]!);
}

/**
 * Simplify a closed polyline: anchored at point 0 and at the point farthest from it, each half simplified separately.
 * Returns indices in order (point 0 first, no repeat).
 */
export function rdpClosedIndices(points: readonly Point[], epsilon: number): number[] {
  const n = points.length;
  if (n < 3) return points.map((_, i) => i);
  let far = 1;
  let farDistance = -1;
  for (let i = 1; i < n; i++) {
    const dx = points[i]!.x - points[0]!.x; const dy = points[i]!.y - points[0]!.y;
    const d = dx * dx + dy * dy;
    if (d > farDistance) { farDistance = d; far = i; }
  }
  const ring = [...points, points[0]!];
  const firstHalf = rdpIndices(ring, epsilon, 0, far);
  const secondHalf = rdpIndices(ring, epsilon, far, n);
  return [...firstHalf, ...secondHalf.slice(1, -1)];
}
