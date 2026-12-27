// Stage 3: closed-stroke detection and corner detection by turn, measured with dot products (no angles).
import type { Point } from './types.js';
import { cosBetween, dist, halfAngle, sub } from './vec.js';

/**
 * Decide whether a stroke closes: its end comes back within `radius` of its start. The search looks at the last 35 % of the
 * stroke for the point nearest the start (an undershoot or a gap) and at the first 35 % for the point nearest the end (an
 * overshoot past the start), and trims the stroke at the better of the two. Returns the trimmed points (without a repeated
 * closing point), or null when the stroke stays open.
 */
export function detectClosure(points: readonly Point[], radius: number): Point[] | null {
  const n = points.length;
  if (n < 8) return null;
  let length = 0;
  for (let i = 1; i < n; i++) length += dist(points[i - 1]!, points[i]!);
  if (length < radius * 4) return null;
  const first = points[0]!;
  const last = points[n - 1]!;
  const window = Math.max(2, Math.floor(n * 0.35));
  let bestTail = { index: n - 1, d: dist(first, last) };
  for (let j = n - window; j < n; j++) {
    const d = dist(first, points[j]!);
    if (d < bestTail.d) bestTail = { index: j, d };
  }
  let bestHead = { index: 0, d: dist(first, last) };
  for (let i = 0; i < window; i++) {
    const d = dist(points[i]!, last);
    if (d < bestHead.d) bestHead = { index: i, d };
  }
  const best = bestHead.d < bestTail.d ? { from: bestHead.index, to: n - 1, d: bestHead.d } : { from: 0, to: bestTail.index, d: bestTail.d };
  if (best.d > radius) return null;
  const kept = points.slice(best.from, best.to + 1);
  // Drop a closing point that repeats the start.
  const spacing = length / (n - 1);
  while (kept.length > 3 && dist(kept[0]!, kept[kept.length - 1]!) < spacing * 0.5) kept.pop();
  return kept.length >= 4 ? kept : null;
}

/**
 * Remove hooks: a short flick at either end of an open stroke (pen-down or pen-up noise) that turns sharply away from the
 * stroke within `support` points of the end. The stroke is cut at the point where it turns most.
 */
export function trimHooks(points: readonly Point[], support: number, cornerCos: number): Point[] {
  const k = Math.max(1, support);
  let start = 0;
  let end = points.length - 1;
  if (points.length <= 4 * k) return [...points];
  let best = 1; let bestCos = 1;
  for (let j = end - 1; j >= end - k; j--) {
    const c = cosBetween(sub(points[j]!, points[j - k]!), sub(points[end]!, points[j]!));
    if (c < bestCos) { bestCos = c; best = j; }
  }
  if (bestCos < cornerCos) end = best;
  bestCos = 1;
  for (let j = 1; j <= k; j++) {
    const c = cosBetween(sub(points[j]!, points[0]!), sub(points[j + k]!, points[j]!));
    if (c < bestCos) { bestCos = c; best = j; }
  }
  if (bestCos < cornerCos) start = best;
  return points.slice(start, end + 1);
}

/**
 * Corner indices: a point whose incoming and outgoing chords over `support` points turn by more than the threshold
 * (cosine below `cornerCos`), and which turns most within its own support window (non-maximum suppression; ties keep the
 * lower index). An open stroke's corner is at least `support` points from either end (`trimHooks` handles flicks at the
 * ends); closed strokes wrap around.
 *
 * A tight smooth bend also turns sharply over a short support, so the turn must be concentrated: over twice the support a
 * corner turns by about the same angle, a smooth bend by about twice as much. A candidate is kept only when the turn over
 * twice the support is below CORNER_GROWTH times the turn over the support (compared through cosines; see `cosOfGrowth`).
 */
export function detectCorners(points: readonly Point[], support: number, cornerCos: number, closed: boolean): number[] {
  const n = points.length;
  const k = Math.max(1, support);
  if (closed ? n < 2 * k + 2 : n < 2 * k + 1) return [];
  const at = (i: number): Point => points[closed ? ((i % n) + n) % n : i]!;
  const cosines = new Array<number>(n).fill(1);
  const from = closed ? 0 : k;
  const to = closed ? n - 1 : n - 1 - k;
  for (let i = from; i <= to; i++) {
    const p = at(i);
    cosines[i] = cosBetween(sub(p, at(i - k)), sub(at(i + k), p));
  }
  const corners: number[] = [];
  for (let i = from; i <= to; i++) {
    const c = cosines[i]!;
    if (c >= cornerCos) continue;
    const wide = closed ? 2 * k : Math.min(2 * k, i, n - 1 - i);
    if (wide > k && (closed ? n >= 4 * k + 2 : true)) {
      const p = at(i);
      const cw = cosBetween(sub(p, at(i - wide)), sub(at(i + wide), p));
      const limit = wide === 2 * k ? cosOfGrowth(c) : cosOfScaled(c, wide / k);
      if (cw < limit) continue;
    }
    let isMin = true;
    for (let j = i - k; j <= i + k && isMin; j++) {
      if (j === i) continue;
      const jj = closed ? ((j % n) + n) % n : j;
      if (jj < 0 || jj >= n) continue;
      const other = cosines[jj]!;
      if (other < c || (other === c && jj < i)) isMin = false;
    }
    if (isMin) corners.push(i);
  }
  return corners;
}

/** Allowed growth of a corner's turn from the support to twice the support (a smooth bend's turn doubles). */
export const CORNER_GROWTH = 1.375;

const multiply = (a: Point, b: Point): Point => ({ x: a.x * b.x - a.y * b.y, y: a.x * b.y + a.y * b.x });

/**
 * cos(1.375 θ) from c = cos θ, θ in [0, π]: the turn as a unit vector, halved three times with the half-angle identities and
 * the pieces multiplied as rotations (θ + θ/4 + θ/8). −1 once 1.375 θ reaches π.
 */
export function cosOfGrowth(c: number): number {
  if (c <= -0.6547) return -1; // θ ≥ 130.9°: 1.375 θ ≥ π
  const turn = { x: c, y: Math.sqrt(Math.max(0, 1 - c * c)) };
  const half = halfAngle(turn); const quarter = halfAngle(half); const eighth = halfAngle(quarter);
  return multiply(multiply(turn, quarter), eighth).x;
}

/** Near an open stroke's end the wider support is shorter than 2k; the allowed growth shrinks with it. */
function cosOfScaled(c: number, ratio: number): number {
  const blend = Math.min(1, Math.max(0, ratio - 1));
  const target = cosOfGrowth(c);
  return c + (target - c) * blend;
}
