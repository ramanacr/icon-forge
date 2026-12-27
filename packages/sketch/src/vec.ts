// Small 2D vector helpers. Only + - * / and Math.sqrt: no angles anywhere (ADR-037, determinism).
import type { Point } from './types.js';

export const pt = (x: number, y: number): Point => ({ x, y });
export const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Point, k: number): Point => ({ x: a.x * k, y: a.y * k });
export const dot = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;
export const cross = (a: Point, b: Point): number => a.x * b.y - a.y * b.x;
export const len = (a: Point): number => Math.sqrt(a.x * a.x + a.y * a.y);
export const dist2 = (a: Point, b: Point): number => { const dx = a.x - b.x; const dy = a.y - b.y; return dx * dx + dy * dy; };
export const dist = (a: Point, b: Point): number => Math.sqrt(dist2(a, b));
export const lerp = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
/** Perpendicular, rotated a quarter turn from +x towards +y. */
export const perp = (a: Point): Point => ({ x: -a.y, y: a.x });

/** Unit vector, or the fallback when the input is (nearly) zero. */
export function unit(a: Point, fallback: Point = { x: 1, y: 0 }): Point {
  const l = len(a);
  return l > 1e-12 ? { x: a.x / l, y: a.y / l } : fallback;
}

/** Cosine of the angle between two vectors (1 when either is zero). */
export function cosBetween(a: Point, b: Point): number {
  const l = len(a) * len(b);
  return l > 1e-12 ? dot(a, b) / l : 1;
}

/** Distance from `p` to the segment `a`–`b`. */
export function segmentDistance(p: Point, a: Point, b: Point): number {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  if (l2 <= 1e-18) return dist(p, a);
  let t = dot(sub(p, a), ab) / l2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return dist(p, { x: a.x + ab.x * t, y: a.y + ab.y * t });
}

/** Unit vector at half the angle of the unit vector (c, s), in (-90°, 90°]: the half-angle identities, sqrt only. */
export function halfAngle(u: Point): Point {
  const c = Math.sqrt(Math.max(0, (1 + u.x) / 2));
  const s = Math.sqrt(Math.max(0, (1 - u.x) / 2));
  return { x: c, y: u.y < 0 ? -s : s };
}

/** Polyline length. */
export function polylineLength(points: readonly Point[], closed = false): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += dist(points[i - 1]!, points[i]!);
  if (closed && points.length > 1) total += dist(points[points.length - 1]!, points[0]!);
  return total;
}

/** Bounding box of points. */
export function bounds(points: readonly Point[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Total least-squares line through points: centroid and the unit principal direction (eigenvector of the 2×2 covariance for
 * its larger eigenvalue), plus both eigenvalues.
 */
export function principalAxis(points: readonly Point[]): { centre: Point; dir: Point; major: number; minor: number } {
  let mx = 0; let my = 0;
  for (const p of points) { mx += p.x; my += p.y; }
  const n = points.length || 1;
  mx /= n; my /= n;
  let sxx = 0; let syy = 0; let sxy = 0;
  for (const p of points) { const dx = p.x - mx; const dy = p.y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  sxx /= n; syy /= n; sxy /= n;
  const { major, minor, dir } = symmetricEigen(sxx, sxy, syy);
  return { centre: { x: mx, y: my }, dir, major, minor };
}

/** Eigen-decomposition of [[a, b], [b, c]]: eigenvalues (major ≥ minor) and the unit eigenvector of the major one. */
export function symmetricEigen(a: number, b: number, c: number): { major: number; minor: number; dir: Point } {
  const half = (a - c) / 2;
  const root = Math.sqrt(half * half + b * b);
  const mean = (a + c) / 2;
  const major = mean + root;
  const minor = mean - root;
  // Two algebraically equal eigenvector candidates; use the better-conditioned one.
  const v1 = { x: b, y: major - a };
  const v2 = { x: major - c, y: b };
  const v = len(v1) >= len(v2) ? v1 : v2;
  let dir = unit(v, a >= c ? { x: 1, y: 0 } : { x: 0, y: 1 });
  // Canonical sign: +x, or +y for vertical, so the result does not depend on rounding noise.
  if (dir.x < 0 || (dir.x === 0 && dir.y < 0)) dir = { x: -dir.x, y: -dir.y };
  return { major, minor, dir };
}
