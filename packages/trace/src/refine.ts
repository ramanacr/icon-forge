// Stage 4, vertex adjustment (Selinger 2003, section 2.3.1). Each polygon edge gets the least-squares line through the loop
// vertices it spans (through their centroid, along the principal axis of their covariance). Each polygon vertex then moves to
// the point of the square of half-side 1/2 around its lattice position that minimises the summed squared distances to the
// lines of its two edges.
import { loopMoments, runMeans, type LoopMoments } from './moments.js';

/** A line as unit normal (nx, ny) and offset: points p on it satisfy nx * p.x + ny * p.y = offset. */
interface FitLine { nx: number; ny: number; offset: number }

/** Least-squares line through unrolled loop vertices first..last (absolute coordinates). */
export function fitLine(moments: LoopMoments, xs: Int32Array, ys: Int32Array, first: number, last: number): FitLine {
  const n = moments.size;
  const means = runMeans(moments, first, last);
  const a = means.xx - means.x * means.x;
  const b = means.xy - means.x * means.y;
  const c = means.yy - means.y * means.y;
  // Larger eigenvalue of [[a, b], [b, c]] and its eigenvector, from whichever row gives the better-conditioned vector.
  const half = (a - c) / 2;
  const lambda = (a + c) / 2 + Math.sqrt(half * half + b * b);
  let dx = b; let dy = lambda - a;
  const ex = lambda - c; const ey = b;
  if (ex * ex + ey * ey > dx * dx + dy * dy) { dx = ex; dy = ey; }
  let length = Math.sqrt(dx * dx + dy * dy);
  if (!(length > 1e-12)) {
    dx = xs[last % n]! - xs[first % n]!; dy = ys[last % n]! - ys[first % n]!;
    length = Math.sqrt(dx * dx + dy * dy);
    if (!(length > 0)) { dx = 1; dy = 0; length = 1; }
  }
  const nx = -dy / length;
  const ny = dx / length;
  const cx = means.x + moments.originX;
  const cy = means.y + moments.originY;
  return { nx, ny, offset: nx * cx + ny * cy };
}

/** Adjusted vertex positions for the polygon with loop indices `corners` (ascending). */
export function refineVertices(xs: Int32Array, ys: Int32Array, corners: Int32Array): { x: Float64Array; y: Float64Array } {
  const n = xs.length;
  const m = corners.length;
  const moments = loopMoments(xs, ys);
  const lines: FitLine[] = [];
  for (let k = 0; k < m; k++) {
    const first = corners[k]!;
    const last = k + 1 < m ? corners[k + 1]! : corners[0]! + n;
    lines.push(fitLine(moments, xs, ys, first, last));
  }
  const outX = new Float64Array(m);
  const outY = new Float64Array(m);
  for (let k = 0; k < m; k++) {
    const p = closestInSquare(lines[k === 0 ? m - 1 : k - 1]!, lines[k]!, xs[corners[k]!]!, ys[corners[k]!]!);
    outX[k] = p.x; outY[k] = p.y;
  }
  return { x: outX, y: outY };
}

/**
 * Minimise Q(p) = (n1.p - o1)^2 + (n2.p - o2)^2 over |p - v| <= 1/2 (max-norm). Work in coordinates relative to v. When the
 * lines are (nearly) parallel the minimiser is not unique, so a small pull towards v makes it unique.
 */
export function closestInSquare(first: FitLine, second: FitLine, vx: number, vy: number): { x: number; y: number } {
  const o1 = first.offset - first.nx * vx - first.ny * vy;
  const o2 = second.offset - second.nx * vx - second.ny * vy;
  let a00 = first.nx * first.nx + second.nx * second.nx;
  let a01 = first.nx * first.ny + second.nx * second.ny;
  let a11 = first.ny * first.ny + second.ny * second.ny;
  const g0 = first.nx * o1 + second.nx * o2;
  const g1 = first.ny * o1 + second.ny * o2;
  if (a00 * a11 - a01 * a01 < 1e-6) { a00 += 1e-3; a11 += 1e-3; }
  const q = (x: number, y: number): number => a00 * x * x + 2 * a01 * x * y + a11 * y * y - 2 * g0 * x - 2 * g1 * y;
  const det = a00 * a11 - a01 * a01;
  const ux = (a11 * g0 - a01 * g1) / det;
  const uy = (a00 * g1 - a01 * g0) / det;
  if (Math.abs(ux) <= 0.5 && Math.abs(uy) <= 0.5) return { x: vx + ux, y: vy + uy };
  // The convex minimum lies outside the square, so the constrained one is on its boundary: minimise along each side.
  const clamp = (value: number): number => Math.min(0.5, Math.max(-0.5, value));
  let bestX = 0; let bestY = 0; let best = Infinity;
  for (const side of [-0.5, 0.5]) {
    const y = clamp((g1 - a01 * side) / a11);
    const valueX = q(side, y);
    if (valueX < best) { best = valueX; bestX = side; bestY = y; }
    const x = clamp((g0 - a01 * side) / a00);
    const valueY = q(x, side);
    if (valueY < best) { best = valueY; bestX = x; bestY = side; }
  }
  return { x: vx + bestX, y: vy + bestY };
}
