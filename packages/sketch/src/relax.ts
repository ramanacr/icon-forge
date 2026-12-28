// D4 smooth brush: relax only the part of a path under the brush. The touched stretch of each subpath is split off (de Casteljau),
// sampled, pulled towards the average of its neighbours with a weight that fades to the brush edge, and refitted with the same
// tangents at both cuts, so the rest of the path keeps its exact coordinates. Only + − × ÷ and sqrt (ADR-037, determinism).
import type { PathDataV1, SegmentV1, SubpathV1 } from '@iconforge/project-model';
import { bezierPoint, endTangent, fitCubics, startTangent, type Cubic } from './fit.js';
import { q } from './output.js';
import { resample } from './input.js';
import type { Point } from './types.js';
import { dist, lerp, segmentDistance, sub, unit } from './vec.js';

export interface RelaxOptions {
  /** Brush radius in the path's units. */
  radius: number;
  /** Arc spacing of the samples; default radius / 8. */
  spacing?: number;
  /** Largest distance of the refitted curve from the relaxed samples; default radius / 16. */
  tolerance?: number;
  /** Relaxation rounds; more is smoother. Default 24. */
  passes?: number;
}

/** A segment as a cubic; `line` keeps it written as a line when it is left alone. */
interface Part { c: Cubic; line: boolean }

const at = (x: number, y: number): Point => ({ x, y });
const tuple = (p: Point): [number, number] => [q(p.x), q(p.y)];
const PROBES = 16;

function partsOf(subpath: SubpathV1): Part[] {
  const parts: Part[] = [];
  const straight = (a: Point, b: Point): Part => ({ c: { p0: a, p1: lerp(a, b, 1 / 3), p2: lerp(a, b, 2 / 3), p3: b }, line: true });
  let from = at(...subpath.start);
  for (const segment of subpath.segments) {
    const to = at(...segment.to);
    if (segment.k === 'L') parts.push(straight(from, to));
    else if (segment.k === 'Q') parts.push({ c: { p0: from, p1: lerp(from, at(...segment.c), 2 / 3), p2: lerp(to, at(...segment.c), 2 / 3), p3: to }, line: false });
    else parts.push({ c: { p0: from, p1: at(...segment.c1), p2: at(...segment.c2), p3: to }, line: false });
    from = to;
  }
  const start = at(...subpath.start);
  if (subpath.closed && dist(from, start) > 0.0005) parts.push(straight(from, start));
  return parts;
}

/** de Casteljau: the two halves of a cubic at t. */
function split(part: Part, t: number): [Part, Part] {
  const { p0, p1, p2, p3 } = part.c;
  const a = lerp(p0, p1, t); const b = lerp(p1, p2, t); const c = lerp(p2, p3, t);
  const d = lerp(a, b, t); const e = lerp(b, c, t); const m = lerp(d, e, t);
  return [{ c: { p0, p1: a, p2: d, p3: m }, line: part.line }, { c: { p0: m, p1: e, p2: c, p3 }, line: part.line }];
}

/**
 * Every part split at the given positions (in sixteenths of a part along the whole path), with the index in the new list at which
 * each position falls, so that the stretch between two positions is a plain slice.
 */
function splitAt(parts: readonly Part[], positions: readonly number[]): { list: Part[]; index: Map<number, number> } {
  const list: Part[] = [];
  const index = new Map<number, number>();
  const sorted = [...positions].sort((x, y) => x - y);
  parts.forEach((part, i) => {
    index.set(i * PROBES, list.length);
    let rest = part;
    let done = 0;
    for (const position of sorted) {
      const t = position / PROBES - i;
      if (t <= done || t >= 1) continue;
      const [left, right] = split(rest, (t - done) / (1 - done));
      list.push(left);
      index.set(position, list.length);
      rest = right;
      done = t;
    }
    list.push(rest);
  });
  index.set(parts.length * PROBES, list.length);
  return { list, index };
}

function dense(parts: readonly Part[]): Point[] {
  const out: Point[] = [parts[0]!.c.p0];
  for (const part of parts) for (let k = 1; k <= PROBES; k++) out.push(part.line ? lerp(part.c.p0, part.c.p3, k / PROBES) : bezierPoint(part.c, k / PROBES));
  return out;
}

function brushDistance(p: Point, brush: readonly Point[]): number {
  let best = Infinity;
  for (let i = 0; i < brush.length; i++) {
    const d = segmentDistance(p, brush[i]!, brush[Math.min(i + 1, brush.length - 1)]!);
    if (d < best) best = d;
  }
  return best;
}

/** Stretches of global parameter under the brush, as [from, to] in sixteenths of a segment. Short gaps are bridged. */
function runs(inside: readonly boolean[]): [number, number][] {
  const out: [number, number][] = [];
  inside.forEach((hit, i) => {
    if (!hit) return;
    const last = out[out.length - 1];
    if (last && i - last[1] <= 4) last[1] = i;
    else out.push([i, i]);
  });
  return out;
}

function relaxPoints(points: readonly Point[], brush: readonly Point[], options: RelaxOptions, closed: boolean): Point[] {
  const weight = points.map(p => {
    const d = brushDistance(p, brush) / options.radius;
    if (d >= 1) return 0;
    const fade = 1 - d * d;
    return fade * fade;
  });
  let current = points.map(p => ({ ...p }));
  const n = current.length;
  for (let pass = 0; pass < (options.passes ?? 24); pass++) {
    current = current.map((p, i) => {
      if (!closed && (i === 0 || i === n - 1)) return p;
      const a = current[(i + n - 1) % n]!; const b = current[(i + 1) % n]!;
      const k = weight[i]! / 2;
      return { x: p.x + k * ((a.x + b.x) / 2 - p.x), y: p.y + k * ((a.y + b.y) / 2 - p.y) };
    });
  }
  return current;
}

function fitted(points: readonly Point[], t1: Point, t2: Point, tolerance: number): Part[] {
  const cubics: Cubic[] = [];
  fitCubics(points, 0, points.length - 1, t1, t2, tolerance, cubics);
  return cubics.map(c => ({ c, line: false }));
}

/** Tangent of the original curve at the start (+1) or end (−1) of a stretch, pointing into it. */
function cutTangent(part: Part, end: 'start' | 'end'): Point {
  const { p0, p1, p2, p3 } = part.c;
  if (end === 'start') return unit(sub(dist(p1, p0) > 1e-9 ? p1 : dist(p2, p0) > 1e-9 ? p2 : p3, p0));
  return unit(sub(dist(p2, p3) > 1e-9 ? p2 : dist(p1, p3) > 1e-9 ? p1 : p0, p3));
}

function written(parts: readonly Part[], start: Point, closed: boolean): SubpathV1 {
  const s = tuple(start);
  const segments: SegmentV1[] = [];
  let from = s;
  for (const part of parts) {
    const to = tuple(part.c.p3);
    const c1 = tuple(part.c.p1); const c2 = tuple(part.c.p2);
    const still = to[0] === from[0] && to[1] === from[1];
    if (part.line) { if (!still) segments.push({ k: 'L', to }); }
    else if (!still || c1[0] !== from[0] || c1[1] !== from[1] || c2[0] !== from[0] || c2[1] !== from[1]) segments.push({ k: 'C', c1, c2, to });
    from = to;
  }
  const last = segments[segments.length - 1];
  if (closed && last?.k === 'L' && last.to[0] === s[0] && last.to[1] === s[1]) segments.pop();
  return { start: s, segments, closed };
}

function relaxSubpath(subpath: SubpathV1, brush: readonly Point[], options: RelaxOptions): SubpathV1 | null {
  let parts = partsOf(subpath);
  if (!parts.length) return null;
  const spacing = options.spacing ?? options.radius / 8;
  const tolerance = options.tolerance ?? options.radius / 16;
  const probe = (): boolean[] => dense(parts).map(p => brushDistance(p, brush) < options.radius * 0.9);
  let inside = probe();
  if (!inside.some(Boolean)) return null;

  if (subpath.closed) {
    if (inside.every(Boolean)) {
      // The whole loop is under the brush: relax it as a loop and fit it with one tangent on both sides of the seam.
      const loop = resample(dense(parts).slice(0, -1).concat(parts[0]!.c.p0), spacing).slice(0, -1);
      if (loop.length < 4) return null;
      const relaxed = relaxPoints(loop, brush, options, true);
      if (relaxed.every((p, i) => dist(p, loop[i]!) < 0.002)) return null;
      const ring = [...relaxed, relaxed[0]!];
      const seam = unit(sub(relaxed[1]!, relaxed[relaxed.length - 1]!));
      return written(fitted(ring, seam, { x: -seam.x, y: -seam.y }, tolerance), relaxed[0]!, true);
    }
    // Start the loop at a segment that the brush does not touch, so no stretch wraps around the seam.
    const free = parts.findIndex((_, i) => !inside.slice(i * PROBES, i * PROBES + 1).some(Boolean));
    if (free > 0) { parts = [...parts.slice(free), ...parts.slice(0, free)]; inside = probe(); }
  }

  const stretches = runs(inside).map(([first, last]): [number, number] => [Math.max(0, first - 1), Math.min(parts.length * PROBES, last + 1)]);
  const cuts = splitAt(parts, stretches.flat());
  const list = cuts.list;
  let changed = false;
  // From the end of the path backwards, so the indices of the earlier stretches stay valid.
  for (const [first, last] of stretches.reverse()) {
    const from = cuts.index.get(first)!;
    const to = cuts.index.get(last)!;
    const middle = list.slice(from, to);
    if (!middle.length) continue;
    const samples = resample(dense(middle), spacing);
    if (samples.length < 3) continue;
    const relaxed = relaxPoints(samples, brush, options, false);
    if (relaxed.every((p, i) => dist(p, samples[i]!) < 0.002)) continue;
    const end = relaxed.length - 1;
    // Against the rest of the path, keep its direction; at a free end of an open path, take the relaxed direction.
    const t1 = from > 0 || subpath.closed ? cutTangent(middle[0]!, 'start') : startTangent(relaxed, 0, end, spacing);
    const t2 = to < list.length || subpath.closed ? cutTangent(middle[middle.length - 1]!, 'end') : endTangent(relaxed, 0, end, spacing);
    list.splice(from, to - from, ...fitted(relaxed, t1, t2, tolerance));
    changed = true;
  }
  return changed ? written(list, list[0]!.c.p0, subpath.closed) : null;
}

/** The path with the stretches under the brush relaxed, or null when the brush changes nothing. */
export function relaxPath(path: PathDataV1, brush: readonly Point[], options: RelaxOptions): PathDataV1 | null {
  if (!brush.length || !(options.radius > 0)) return null;
  let changed = false;
  const out = path.map(subpath => {
    const next = relaxSubpath(subpath, brush, options);
    if (!next) return subpath;
    changed = true;
    return next;
  });
  return changed ? out : null;
}
