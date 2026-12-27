// Stage 5: piecewise cubic Bézier fitting after Philip J. Schneider, "An Algorithm for Automatically Fitting Digitized Curves",
// Graphics Gems (1990): chord-length parameters, least-squares handle lengths along fixed end tangents, Newton–Raphson
// reparameterisation, and a split at the worst point with a shared centre tangent (G1 at every split). Our own code; the
// departures (wider Newton window, Richardson end tangents, handle cap) are listed in ADR-037.
import type { Point } from './types.js';
import { add, dist, dot, scale, sub, unit } from './vec.js';

export interface Cubic { p0: Point; p1: Point; p2: Point; p3: Point }

const MAX_ITERATIONS = 8;

export function bezierPoint(c: Cubic, t: number): Point {
  const mt = 1 - t;
  const a = mt * mt * mt; const b = 3 * mt * mt * t; const d = 3 * mt * t * t; const e = t * t * t;
  return { x: a * c.p0.x + b * c.p1.x + d * c.p2.x + e * c.p3.x, y: a * c.p0.y + b * c.p1.y + d * c.p2.y + e * c.p3.y };
}

function bezierDerivative(c: Cubic, t: number): Point {
  const mt = 1 - t;
  const a = 3 * mt * mt; const b = 6 * mt * t; const d = 3 * t * t;
  return {
    x: a * (c.p1.x - c.p0.x) + b * (c.p2.x - c.p1.x) + d * (c.p3.x - c.p2.x),
    y: a * (c.p1.y - c.p0.y) + b * (c.p2.y - c.p1.y) + d * (c.p3.y - c.p2.y),
  };
}

function bezierSecond(c: Cubic, t: number): Point {
  const mt = 1 - t;
  return {
    x: 6 * mt * (c.p2.x - 2 * c.p1.x + c.p0.x) + 6 * t * (c.p3.x - 2 * c.p2.x + c.p1.x),
    y: 6 * mt * (c.p2.y - 2 * c.p1.y + c.p0.y) + 6 * t * (c.p3.y - 2 * c.p2.y + c.p1.y),
  };
}

/**
 * Unit tangent at `points[from]` looking along `step` (+1 or −1) within [first, last]. A chord of length h leans into the
 * curve by about κh/2, so the chords to the points about `reach` and 2·`reach` away are combined as 2·c(h) − c(2h) (Richardson
 * extrapolation), which cancels that first-order lean. Short pieces use the single chord.
 */
function tangentAt(points: readonly Point[], from: number, step: 1 | -1, first: number, last: number, reach: number): Point {
  const p = points[from]!;
  const inRange = (j: number): boolean => j >= first && j <= last;
  let j1 = from + step;
  while (inRange(j1 + step) && dist(points[j1]!, p) < reach) j1 += step;
  const near = unit(sub(points[j1]!, p));
  let j2 = j1;
  while (inRange(j2 + step) && dist(points[j2]!, p) < 2 * reach) j2 += step;
  if (j2 === j1 || dist(points[j2]!, p) < 1.5 * reach) return near;
  const far = unit(sub(points[j2]!, p));
  const t = { x: 2 * near.x - far.x, y: 2 * near.y - far.y };
  return unit(t, near);
}

/** Unit tangent at the start of `points[first..last]`, pointing forward. */
export function startTangent(points: readonly Point[], first: number, last: number, reach: number): Point {
  return tangentAt(points, first, 1, first, last, reach);
}

/** Unit tangent at the end of `points[first..last]`, pointing back into the curve. */
export function endTangent(points: readonly Point[], first: number, last: number, reach: number): Point {
  return tangentAt(points, last, -1, first, last, reach);
}

/** Unit tangent through an interior point (pointing backwards), from neighbours up to two points away on each side. */
function centreTangent(points: readonly Point[], first: number, last: number, i: number): Point {
  const k = Math.min(2, i - first, last - i);
  return unit(sub(points[i - k]!, points[i + k]!));
}

function chordParameters(points: readonly Point[], first: number, last: number): number[] {
  const u = [0];
  for (let i = first + 1; i <= last; i++) u.push(u[u.length - 1]! + dist(points[i]!, points[i - 1]!));
  const total = u[u.length - 1]!;
  return total > 0 ? u.map(v => v / total) : u.map((_, i) => i / Math.max(1, u.length - 1));
}

function generateBezier(points: readonly Point[], first: number, last: number, u: readonly number[], t1: Point, t2: Point): Cubic {
  const p0 = points[first]!;
  const p3 = points[last]!;
  let c00 = 0; let c01 = 0; let c11 = 0; let x0 = 0; let x1 = 0;
  for (let i = 0; i < u.length; i++) {
    const t = u[i]!; const mt = 1 - t;
    const b0 = mt * mt * mt; const b1 = 3 * mt * mt * t; const b2 = 3 * mt * t * t; const b3 = t * t * t;
    const a1 = scale(t1, b1); const a2 = scale(t2, b2);
    c00 += dot(a1, a1); c01 += dot(a1, a2); c11 += dot(a2, a2);
    const p = points[first + i]!;
    const tmp = { x: p.x - (p0.x * (b0 + b1) + p3.x * (b2 + b3)), y: p.y - (p0.y * (b0 + b1) + p3.y * (b2 + b3)) };
    x0 += dot(a1, tmp); x1 += dot(a2, tmp);
  }
  const det = c00 * c11 - c01 * c01;
  const segment = dist(p0, p3);
  let alpha1 = 0; let alpha2 = 0;
  if (Math.abs(det) > 1e-12) {
    alpha1 = (x0 * c11 - x1 * c01) / det;
    alpha2 = (c00 * x1 - c01 * x0) / det;
  }
  // Schneider's fallback: a degenerate or reversed handle becomes a third of the chord. Very long handles (loops) are capped.
  const epsilon = 1e-6 * segment;
  if (!(alpha1 > epsilon) || !(alpha2 > epsilon) || alpha1 > 2 * segment || alpha2 > 2 * segment) {
    alpha1 = segment / 3; alpha2 = segment / 3;
  }
  return { p0, p1: add(p0, scale(t1, alpha1)), p2: add(p3, scale(t2, alpha2)), p3 };
}

/** One Newton–Raphson step per parameter towards the nearest point on the curve, clamped to [0, 1]. */
function reparameterise(points: readonly Point[], first: number, c: Cubic, u: readonly number[]): number[] {
  return u.map((t, i) => {
    const p = points[first + i]!;
    const q = bezierPoint(c, t); const q1 = bezierDerivative(c, t); const q2 = bezierSecond(c, t);
    const diff = sub(q, p);
    const numerator = dot(diff, q1);
    const denominator = dot(q1, q1) + dot(diff, q2);
    if (Math.abs(denominator) < 1e-12) return t;
    const next = t - numerator / denominator;
    return next < 0 ? 0 : next > 1 ? 1 : next;
  });
}

function maxError(points: readonly Point[], first: number, last: number, c: Cubic, u: readonly number[]): { error: number; split: number } {
  let error = 0;
  let split = Math.floor((first + last) / 2);
  for (let i = first + 1; i < last; i++) {
    const q = bezierPoint(c, u[i - first]!);
    const dx = q.x - points[i]!.x; const dy = q.y - points[i]!.y;
    const d = dx * dx + dy * dy;
    if (d > error) { error = d; split = i; }
  }
  return { error, split };
}

/**
 * Fit cubics to `points[first..last]` with end tangents `t1` (start, pointing forward) and `t2` (end, pointing back), so that
 * every point is within `tolerance` of the curve at its parameter. Cubics are appended to `out` in order.
 */
export function fitCubics(points: readonly Point[], first: number, last: number, t1: Point, t2: Point, tolerance: number, out: Cubic[], depth = 0): void {
  const p0 = points[first]!;
  const p3 = points[last]!;
  if (last - first === 1) {
    const d = dist(p0, p3) / 3;
    out.push({ p0, p1: add(p0, scale(t1, d)), p2: add(p3, scale(t2, d)), p3 });
    return;
  }
  const errorSq = tolerance * tolerance;
  let u = chordParameters(points, first, last);
  let curve = generateBezier(points, first, last, u, t1, t2);
  let { error, split } = maxError(points, first, last, curve, u);
  if (error < errorSq) { out.push(curve); return; }
  // Schneider reparameterises only when the error is below four times the tolerance (squared). Chord-length parameters are
  // poor on curves whose speed varies a lot, so we also try while each Newton round still cuts the error by a tenth, and
  // split once it stalls.
  const close = error < errorSq * 4;
  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    const before = error;
    const nextU = reparameterise(points, first, curve, u);
    const nextCurve = generateBezier(points, first, last, nextU, t1, t2);
    const next = maxError(points, first, last, nextCurve, nextU);
    if (!close && next.error > before * 0.9) break;
    u = nextU; curve = nextCurve; error = next.error; split = next.split;
    if (error < errorSq) { out.push(curve); return; }
  }
  if (depth > 40) { out.push(curve); return; }
  if (split <= first) split = first + 1;
  if (split >= last) split = last - 1;
  const centre = centreTangent(points, first, last, split);
  fitCubics(points, first, split, t1, centre, tolerance, out, depth + 1);
  fitCubics(points, split, last, scale(centre, -1), t2, tolerance, out, depth + 1);
}
