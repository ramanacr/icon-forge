// Shape recognition: least-squares fits of a line, a circular arc, a circle or ellipse, a (rounded) rectangle, and polygons,
// each scored by its root-mean-square distance to the stroke relative to the stroke's size. Vectors only, no angles.
import type { Point, ShapeKind } from './types.js';
import { rdpClosedIndices } from './rdp.js';
import {
  bounds, cross, dist, dot, halfAngle, len, perp, principalAxis, segmentDistance, sub, symmetricEigen, unit,
} from './vec.js';

/** Relative rms error at which a candidate's confidence reaches 0 (confidence = 1 − relative error / limit). */
export const ERROR_LIMIT = 0.04;
/** A line's confidence reaches 0 at a largest sideways deviation of 10 % of its length. */
export const LINE_LIMIT = 0.1;

export interface LineFit { kind: 'line'; a: Point; b: Point; dir: Point; ratio: number; error: number }
export interface ArcFit { kind: 'arc'; centre: Point; r: number; start: Point; mid: Point; end: Point; error: number }
export interface EllipseFit { kind: 'circle' | 'ellipse'; centre: Point; rx: number; ry: number; dir: Point; aligned: boolean; error: number }
export interface RectFit { kind: 'rect' | 'roundedRect'; centre: Point; hw: number; hh: number; radius: number; dir: Point; aligned: boolean; error: number }
export interface PolygonFit { kind: 'triangle' | 'polygon' | 'polyline'; vertices: Point[]; closed: boolean; error: number }
export type ShapeFit = LineFit | ArcFit | EllipseFit | RectFit | PolygonFit;

/** Shape size used to normalise errors: the larger side of the bounding box. */
export function shapeSize(points: readonly Point[]): number {
  const b = bounds(points);
  return Math.max(b.maxX - b.minX, b.maxY - b.minY, 1e-9);
}

export function confidenceOf(fit: ShapeFit, size: number): number {
  const relative = fit.kind === 'line' ? fit.ratio / LINE_LIMIT : fit.error / size / ERROR_LIMIT;
  return Math.max(0, Math.min(1, 1 - relative));
}

/** Preference among candidates with similar errors: simpler shapes first. */
export const COMPLEXITY: Record<ShapeKind, number> = {
  line: 1, circle: 1, arc: 1.05, rect: 1.1, ellipse: 1.15, triangle: 1.15, roundedRect: 1.2, polyline: 1.2, polygon: 1.3,
};

const rms = (sum: number, n: number): number => Math.sqrt(sum / Math.max(1, n));

/** Snap a unit direction to the nearest axis when within `tolerance` (a sine); 45° too when `diagonal`. */
export function snapDirection(dir: Point, tolerance: number, diagonal: boolean): { dir: Point; snapped: 'horizontal' | 'vertical' | 'diagonal' | null } {
  if (Math.abs(dir.y) < tolerance) return { dir: { x: dir.x < 0 ? -1 : 1, y: 0 }, snapped: 'horizontal' };
  if (Math.abs(dir.x) < tolerance) return { dir: { x: 0, y: dir.y < 0 ? -1 : 1 }, snapped: 'vertical' };
  // |cos − sin| = √2 · |sin(δ)| for a direction δ away from 45°.
  if (diagonal && Math.abs(Math.abs(dir.x) - Math.abs(dir.y)) < tolerance * Math.SQRT2) {
    const h = Math.SQRT1_2;
    return { dir: { x: dir.x < 0 ? -h : h, y: dir.y < 0 ? -h : h }, snapped: 'diagonal' };
  }
  return { dir, snapped: null };
}

// ---------------------------------------------------------------------------------------------------------------- line

/** Total least-squares line; the ends are the first and last points projected onto it. Back-tracking strokes never fit. */
export function fitLine(points: readonly Point[]): LineFit | null {
  if (points.length < 2) return null;
  const { centre, dir } = principalAxis(points);
  const first = points[0]!; const last = points[points.length - 1]!;
  let d = dir;
  if (dot(sub(last, first), d) < 0) d = { x: -d.x, y: -d.y };
  const project = (p: Point): Point => { const t = dot(sub(p, centre), d); return { x: centre.x + d.x * t, y: centre.y + d.y * t }; };
  const a = project(first); const b = project(last);
  const length = dist(a, b);
  if (length <= 1e-9) return null;
  let worst = 0; let sum = 0;
  for (const p of points) {
    const off = Math.abs(cross(d, sub(p, centre)));
    if (off > worst) worst = off;
    sum += off * off;
    const t = dot(sub(p, a), d) / length;
    if (t < -0.1 || t > 1.1) return { kind: 'line', a, b, dir: d, ratio: Infinity, error: Infinity };
  }
  return { kind: 'line', a, b, dir: d, ratio: worst / length, error: rms(sum, points.length) };
}

// ----------------------------------------------------------------------------------------------------------------- arc

function solve3(m: number[][], r: number[]): number[] | null {
  const a = m.map((row, i) => [...row, r[i]!]);
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) if (Math.abs(a[row]![col]!) > Math.abs(a[pivot]![col]!)) pivot = row;
    if (Math.abs(a[pivot]![col]!) < 1e-12) return null;
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const f = a[row]![col]! / a[col]![col]!;
      for (let k = col; k < 4; k++) a[row]![k] = a[row]![k]! - f * a[col]![k]!;
    }
  }
  return [a[0]![3]! / a[0]![0]!, a[1]![3]! / a[1]![1]!, a[2]![3]! / a[2]![2]!];
}

/** Algebraic circle fit (Kåsa 1976): linear least squares on x² + y² + Dx + Ey + F = 0, in coordinates about the mean. */
export function fitCircleAlgebraic(points: readonly Point[]): { centre: Point; r: number } | null {
  const n = points.length;
  if (n < 3) return null;
  let mx = 0; let my = 0;
  for (const p of points) { mx += p.x; my += p.y; }
  mx /= n; my /= n;
  let sxx = 0; let sxy = 0; let syy = 0; let sx = 0; let sy = 0; let sxz = 0; let syz = 0; let sz = 0;
  for (const p of points) {
    const x = p.x - mx; const y = p.y - my; const z = x * x + y * y;
    sxx += x * x; sxy += x * y; syy += y * y; sx += x; sy += y; sxz += x * z; syz += y * z; sz += z;
  }
  const s = solve3([[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], [-sxz, -syz, -sz]);
  if (!s) return null;
  const [d, e, f] = s as [number, number, number];
  const r2 = (d * d + e * e) / 4 - f;
  if (!(r2 > 0)) return null;
  return { centre: { x: mx - d / 2, y: my - e / 2 }, r: Math.sqrt(r2) };
}

/** A circular arc through an open stroke: curved enough not to be a line, turning one way, sweep below a full turn. */
export function fitArc(points: readonly Point[]): ArcFit | null {
  const n = points.length;
  if (n < 5) return null;
  const circle = fitCircleAlgebraic(points);
  if (!circle) return null;
  const { centre, r } = circle;
  const size = shapeSize(points);
  if (r > 4 * size) return null;
  const first = points[0]!; const last = points[n - 1]!;
  const chord = dist(first, last);
  let sagitta = 0;
  for (const p of points) sagitta = Math.max(sagitta, chord > 1e-9 ? segmentDistance(p, first, last) : dist(p, first));
  if (sagitta < 0.08 * Math.max(chord, 1e-9)) return null;
  let sum = 0; let positive = 0; let negative = 0;
  for (let i = 0; i < n; i++) {
    const p = points[i]!;
    const d = dist(p, centre) - r;
    sum += d * d;
    if (i > 0) {
      const c = cross(sub(points[i - 1]!, centre), sub(p, centre));
      if (c > 0) positive++; else if (c < 0) negative++;
    }
  }
  if (Math.min(positive, negative) > 0.1 * (n - 1)) return null;
  // The arc-length midpoint of the stroke fixes which way round the arc goes.
  let total = 0;
  for (let i = 1; i < n; i++) total += dist(points[i - 1]!, points[i]!);
  let walked = 0; let mid = points[0]!;
  for (let i = 1; i < n; i++) { walked += dist(points[i - 1]!, points[i]!); if (walked >= total / 2) { mid = points[i]!; break; } }
  const onCircle = (p: Point): Point => { const u = unit(sub(p, centre)); return { x: centre.x + u.x * r, y: centre.y + u.y * r }; };
  return { kind: 'arc', centre, r, start: onCircle(first), mid: onCircle(mid), end: onCircle(last), error: rms(sum, n) };
}

export interface ArcCubic { p0: Point; p1: Point; p2: Point; p3: Point }

/**
 * Cubic Bézier pieces of the circular arc from `start` through `mid` to `end`, each at most a quarter turn. The handle length
 * of a piece turning by θ is (4/3)·tan(θ/4)·r, with tan(θ/4) found from the bisector: |a × h| / (1 + a · h).
 */
export function arcCubics(centre: Point, r: number, start: Point, mid: Point, end: Point): ArcCubic[] {
  const a = unit(sub(start, centre)); const m = unit(sub(mid, centre)); const b = unit(sub(end, centre));
  let sense = cross(a, m);
  if (sense === 0) sense = cross(m, b);
  const sign = sense < 0 ? -1 : 1;
  const bisect = (u: Point, v: Point): Point => {
    const s = { x: u.x + v.x, y: u.y + v.y };
    return len(s) > 1e-9 ? unit(s) : { x: -u.y * sign, y: u.x * sign };
  };
  const units: Point[] = [];
  const split = (u: Point, v: Point, depth: number): void => {
    if (dot(u, v) < 0 && depth < 4) { const h = bisect(u, v); split(u, h, depth + 1); split(h, v, depth + 1); return; }
    units.push(v);
  };
  units.push(a);
  split(a, m, 0);
  split(m, b, 0);
  const out: ArcCubic[] = [];
  for (let i = 1; i < units.length; i++) {
    const u = units[i - 1]!; const v = units[i]!;
    const h = bisect(u, v);
    const tanQuarter = Math.abs(cross(u, h)) / (1 + dot(u, h));
    const k = (4 / 3) * tanQuarter * r;
    const tu = { x: -u.y * sign, y: u.x * sign }; const tv = { x: -v.y * sign, y: v.x * sign };
    const p0 = { x: centre.x + u.x * r, y: centre.y + u.y * r }; const p3 = { x: centre.x + v.x * r, y: centre.y + v.y * r };
    out.push({ p0, p1: { x: p0.x + tu.x * k, y: p0.y + tu.y * k }, p2: { x: p3.x - tv.x * k, y: p3.y - tv.y * k }, p3 });
  }
  return out;
}

// --------------------------------------------------------------------------------------------------- circle and ellipse

/**
 * Area moments of a closed polygon (Green's theorem): signed area, centroid and central second moments per unit area. For
 * an ellipse with semi-axes a ≥ b the moment along the major axis is a²/4, so the radii need no π.
 */
export function areaMoments(ring: readonly Point[]): { area: number; centre: Point; xx: number; xy: number; yy: number } | null {
  const n = ring.length;
  if (n < 3) return null;
  const o = ring[0]!;
  let a2 = 0; let cx = 0; let cy = 0; let ixx = 0; let iyy = 0; let ixy = 0;
  for (let i = 0; i < n; i++) {
    const p = ring[i]!; const q = ring[(i + 1) % n]!;
    const x0 = p.x - o.x; const y0 = p.y - o.y; const x1 = q.x - o.x; const y1 = q.y - o.y;
    const c = x0 * y1 - x1 * y0;
    a2 += c;
    cx += (x0 + x1) * c; cy += (y0 + y1) * c;
    ixx += (x0 * x0 + x0 * x1 + x1 * x1) * c;
    iyy += (y0 * y0 + y0 * y1 + y1 * y1) * c;
    ixy += (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * c;
  }
  const area = a2 / 2;
  if (Math.abs(area) < 1e-9) return null;
  const mx = cx / (3 * a2); const my = cy / (3 * a2);
  // ∫x² dA = Σ(...)c / 12 etc.; divide by the signed area so the winding direction cancels.
  const xx = ixx / 12 / area - mx * mx;
  const yy = iyy / 12 / area - my * my;
  const xy = ixy / 24 / area - mx * my;
  return { area: Math.abs(area), centre: { x: mx + o.x, y: my + o.y }, xx, xy, yy };
}

/** Minor-to-major axis ratio from which an ellipse is taken for a circle. */
export const CIRCLE_RATIO = 0.88;

/** Circle and ellipse candidates of a closed ring. */
export function fitEllipses(ring: readonly Point[], angleTolerance: number): EllipseFit[] {
  const moments = areaMoments(ring);
  if (!moments) return [];
  const { centre } = moments;
  const out: EllipseFit[] = [];
  // Circle: centre from the area centroid, radius the mean distance to it.
  let mean = 0;
  for (const p of ring) mean += dist(p, centre);
  mean /= ring.length;
  let sum = 0;
  for (const p of ring) { const d = dist(p, centre) - mean; sum += d * d; }
  out.push({ kind: 'circle', centre, rx: mean, ry: mean, dir: { x: 1, y: 0 }, aligned: true, error: rms(sum, ring.length) });
  const eigen = symmetricEigen(moments.xx, moments.xy, moments.yy);
  if (!(eigen.minor > 0)) return out;
  const a = 2 * Math.sqrt(eigen.major); const b = 2 * Math.sqrt(eigen.minor);
  // A nearly round ellipse is a circle drawn by hand: only the circle competes.
  if (b / a >= CIRCLE_RATIO) return out;
  const snapped = snapDirection(eigen.dir, angleTolerance, false);
  const dir = snapped.dir;
  const v = perp(dir);
  let e = 0;
  for (const p of ring) {
    const d = sub(p, centre);
    const u = dot(d, dir); const w = dot(d, v);
    const f = (u * u) / (a * a) + (w * w) / (b * b) - 1;
    const gx = (2 * u) / (a * a); const gy = (2 * w) / (b * b);
    const g = Math.sqrt(gx * gx + gy * gy);
    const distance = g > 1e-12 ? f / g : 0;
    e += distance * distance;
  }
  const aligned = snapped.snapped !== null;
  const vertical = snapped.snapped === 'vertical';
  out.push({ kind: 'ellipse', centre, rx: aligned && vertical ? b : a, ry: aligned && vertical ? a : b, dir: aligned ? { x: 1, y: 0 } : dir, aligned, error: rms(e, ring.length) });
  return out;
}

// ------------------------------------------------------------------------------------------------------------ rectangle

/** Signed distance from (u, v) to a centred rounded rectangle with half sizes hw, hh and corner radius r. */
function roundedRectDistance(u: number, v: number, hw: number, hh: number, r: number): number {
  const qx = Math.abs(u) - hw + r; const qy = Math.abs(v) - hh + r;
  const ox = Math.max(qx, 0); const oy = Math.max(qy, 0);
  return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - r;
}

/**
 * Orientation of a closed polygon's edges modulo a quarter turn: edge directions raised to the fourth power (double-angle
 * formulas twice), summed weighted by length, then halved twice with the half-angle identities.
 */
export function quarterTurnOrientation(vertices: readonly Point[]): { dir: Point; strength: number } {
  let x = 0; let y = 0; let total = 0;
  for (let i = 0; i < vertices.length; i++) {
    const e = sub(vertices[(i + 1) % vertices.length]!, vertices[i]!);
    const l = len(e);
    if (l <= 1e-12) continue;
    const c = e.x / l; const s = e.y / l;
    const c2 = c * c - s * s; const s2 = 2 * c * s;
    const c4 = c2 * c2 - s2 * s2; const s4 = 2 * c2 * s2;
    x += l * c4; y += l * s4; total += l;
  }
  const resultant = Math.sqrt(x * x + y * y);
  if (total <= 0 || resultant <= 1e-12) return { dir: { x: 1, y: 0 }, strength: 0 };
  return { dir: halfAngle(halfAngle({ x: x / resultant, y: y / resultant })), strength: resultant / total };
}

/** Rectangle and rounded rectangle candidate of a closed ring (one of them: the radius choice decides the kind). */
export function fitRect(ring: readonly Point[], polygon: readonly Point[], setRadius: number, angleTolerance: number): RectFit | null {
  if (ring.length < 8 || polygon.length < 3) return null;
  const orientation = quarterTurnOrientation(polygon);
  if (orientation.strength < 0.5) return null;
  const snapped = snapDirection(orientation.dir, angleTolerance, true);
  const dir = snapped.dir;
  const aligned = snapped.snapped === 'horizontal' || snapped.snapped === 'vertical';
  const v = perp(dir);
  let mx = 0; let my = 0;
  for (const p of ring) { mx += p.x; my += p.y; }
  const origin = { x: mx / ring.length, y: my / ring.length };
  const uv = ring.map(p => { const d = sub(p, origin); return { u: dot(d, dir), v: dot(d, v) }; });
  let left = Infinity; let right = -Infinity; let top = Infinity; let bottom = -Infinity;
  for (const p of uv) { left = Math.min(left, p.u); right = Math.max(right, p.u); top = Math.min(top, p.v); bottom = Math.max(bottom, p.v); }
  // Least-squares sides: each point belongs to its nearest side, a side sits at the mean of its points.
  for (let iteration = 0; iteration < 3; iteration++) {
    const sums = [0, 0, 0, 0]; const counts = [0, 0, 0, 0];
    for (const p of uv) {
      const d = [Math.abs(p.u - left), Math.abs(p.u - right), Math.abs(p.v - top), Math.abs(p.v - bottom)];
      let side = 0;
      for (let s = 1; s < 4; s++) if (d[s]! < d[side]!) side = s;
      sums[side] = sums[side]! + (side < 2 ? p.u : p.v);
      counts[side] = counts[side]! + 1;
    }
    if (counts[0]) left = sums[0]! / counts[0]!;
    if (counts[1]) right = sums[1]! / counts[1]!;
    if (counts[2]) top = sums[2]! / counts[2]!;
    if (counts[3]) bottom = sums[3]! / counts[3]!;
  }
  const hw = (right - left) / 2; const hh = (bottom - top) / 2;
  if (!(hw > 0) || !(hh > 0)) return null;
  const cu = (left + right) / 2; const cv = (top + bottom) / 2;
  const centre = { x: origin.x + dir.x * cu + v.x * cv, y: origin.y + dir.y * cu + v.y * cv };
  const local = uv.map(p => ({ u: p.u - cu, v: p.v - cv }));
  const cap = 0.8 * Math.min(hw, hh);
  // Radius estimate: a rounded corner stays r(√2 − 1) away from the sharp corner.
  let estimate = 0;
  for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    let nearest = Infinity;
    for (const p of local) { const du = p.u - su * hw; const dv = p.v - sv * hh; nearest = Math.min(nearest, du * du + dv * dv); }
    estimate += Math.sqrt(nearest) / (Math.SQRT2 - 1);
  }
  estimate = Math.min(cap, Math.round((estimate / 4) * 4) / 4);
  const errorFor = (r: number): number => {
    let sum = 0;
    for (const p of local) { const d = roundedRectDistance(p.u, p.v, hw, hh, r); sum += d * d; }
    return rms(sum, local.length);
  };
  const sharp = errorFor(0);
  const set = setRadius > 0 && setRadius <= cap ? errorFor(setRadius) : Infinity;
  const free = estimate > 0 ? errorFor(estimate) : Infinity;
  const best = Math.min(sharp, set, free);
  // Prefer a sharp corner, then the set's roundness, when they fit nearly as well as the free estimate.
  const radius = sharp <= best * 1.1 ? 0 : set <= best * 1.2 ? setRadius : estimate;
  const error = radius === 0 ? sharp : radius === setRadius ? set : free;
  return { kind: radius > 0 ? 'roundedRect' : 'rect', centre, hw, hh, radius, dir: aligned ? { x: 1, y: 0 } : dir, aligned, error };
}

// -------------------------------------------------------------------------------------------------------------- polygons

/** A side's direction turned to 0°, 45° or 90° when within the angle tolerance and when its ends then move at most `maxShift`. */
function snapSide(dir: Point, length: number, angleTolerance: number, maxShift: number): Point {
  const snapped = snapDirection(dir, angleTolerance, true);
  return snapped.snapped && (length / 2) * Math.abs(cross(dir, snapped.dir)) <= maxShift ? snapped.dir : dir;
}

function lineIntersection(p: Point, d: Point, q: Point, e: Point): Point | null {
  const denominator = cross(d, e);
  if (Math.abs(denominator) < 0.2) return null; // nearly parallel sides: keep the drawn vertex
  const t = cross(sub(q, p), e) / denominator;
  return { x: p.x + d.x * t, y: p.y + d.y * t };
}

function polylineError(points: readonly Point[], vertices: readonly Point[], closed: boolean): number {
  let sum = 0;
  const edges = closed ? vertices.length : vertices.length - 1;
  for (const p of points) {
    let best = Infinity;
    for (let i = 0; i < edges; i++) best = Math.min(best, segmentDistance(p, vertices[i]!, vertices[(i + 1) % vertices.length]!));
    sum += best * best;
  }
  return rms(sum, points.length);
}

/** Drop vertices where the polygon barely turns (cosine of the turn above `cos`). */
function dropFlatVertices(indices: number[], ring: readonly Point[], cos: number): number[] {
  let changed = true;
  let out = [...indices];
  while (changed && out.length > 3) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const a = ring[out[(i - 1 + out.length) % out.length]!]!; const b = ring[out[i]!]!; const c = ring[out[(i + 1) % out.length]!]!;
      const turn = dot(unit(sub(b, a)), unit(sub(c, b)));
      if (turn > cos) { out = out.filter((_, j) => j !== i); changed = true; break; }
    }
  }
  return out;
}

/**
 * Closed polygon candidate (triangle or polygon of up to 8 sides): Ramer–Douglas–Peucker vertices, each side refitted by
 * total least squares (turned to 0°, 45° or 90° when within `angleTolerance` and
 * the turn moves its ends by at most the RDP tolerance) and neighbouring sides intersected. Every
 * vertex but one must lie at a detected corner, so a smooth curve is never taken for a polygon.
 */
export function fitPolygon(ring: readonly Point[], corners: readonly number[], tolerance: number, cornerReach: number, angleTolerance = 0): PolygonFit | null {
  const n = ring.length;
  let indices = rdpClosedIndices(ring, tolerance);
  indices = dropFlatVertices(indices, ring, 0.97);
  const m = indices.length;
  if (m < 3 || m > 8) return null;
  let misses = 0;
  for (const index of indices) {
    if (!corners.some(c => dist(ring[c]!, ring[index]!) <= cornerReach)) misses++;
  }
  if (misses > 1) return null;
  const sides = indices.map((from, i) => {
    const to = indices[(i + 1) % m]!;
    const pts: Point[] = [];
    for (let j = from; ; j = (j + 1) % n) { pts.push(ring[j]!); if (j === to) break; }
    const side = pts.length >= 3 ? principalAxis(pts) : { centre: ring[from]!, dir: unit(sub(ring[to]!, ring[from]!)) };
    return { centre: side.centre, dir: snapSide(side.dir, dist(ring[from]!, ring[to]!), angleTolerance, tolerance) };
  });
  const vertices = indices.map((index, i) => {
    const before = sides[(i - 1 + m) % m]!; const after = sides[i]!;
    return lineIntersection(before.centre, before.dir, after.centre, after.dir) ?? ring[index]!;
  });
  return { kind: m === 3 ? 'triangle' : 'polygon', vertices, closed: true, error: polylineError(ring, vertices, true) };
}

/** Open polyline candidate: at least one corner and every piece between corners straight (sides snapped as for polygons). */
export function fitPolyline(points: readonly Point[], corners: readonly number[], straightTolerance: number, angleTolerance = 0): PolygonFit | null {
  if (corners.length === 0) return null;
  const cuts = [0, ...corners, points.length - 1];
  const sides: { centre: Point; dir: Point }[] = [];
  for (let i = 1; i < cuts.length; i++) {
    const piece = points.slice(cuts[i - 1]!, cuts[i]! + 1);
    const a = piece[0]!; const b = piece[piece.length - 1]!;
    const length = dist(a, b);
    let worst = 0;
    for (const p of piece) worst = Math.max(worst, segmentDistance(p, a, b));
    if (worst > Math.max(straightTolerance, 0.06 * length)) return null;
    const side = piece.length >= 3 ? principalAxis(piece) : { centre: a, dir: unit(sub(b, a)) };
    sides.push({ centre: side.centre, dir: snapSide(side.dir, length, angleTolerance, straightTolerance) });
  }
  const project = (p: Point, side: { centre: Point; dir: Point }): Point => {
    const t = dot(sub(p, side.centre), side.dir);
    return { x: side.centre.x + side.dir.x * t, y: side.centre.y + side.dir.y * t };
  };
  const vertices: Point[] = [project(points[0]!, sides[0]!)];
  for (let i = 1; i < sides.length; i++) {
    vertices.push(lineIntersection(sides[i - 1]!.centre, sides[i - 1]!.dir, sides[i]!.centre, sides[i]!.dir) ?? points[cuts[i]!]!);
  }
  vertices.push(project(points[points.length - 1]!, sides[sides.length - 1]!));
  return { kind: 'polyline', vertices, closed: false, error: polylineError(points, vertices, false) };
}
