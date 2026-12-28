// D4 curvature pen: one smooth curve through the clicked points. Uniform Catmull-Rom tangents written as cubic Béziers, so the
// curve passes through every point exactly. A corner (and the open end) has no shared tangent; the handle there is the natural
// end condition (half-way to the other handle). Only + − × ÷ and sqrt (ADR-037, determinism).
import type { SubpathV1 } from '@iconforge/project-model';
import { resolveSketchOptions } from './options.js';
import { pathNode, q, subpathOf, type Piece } from './output.js';
import type { Point, SketchNode, SketchOptions } from './types.js';
import { add, dist, lerp, scale, sub } from './vec.js';

export interface CurvaturePoint extends Point { corner?: boolean }

/** Drop points that round to the same place as their neighbour (and, when closed, the last one that repeats the first). */
function distinct(points: readonly CurvaturePoint[], closed: boolean): CurvaturePoint[] {
  const out: CurvaturePoint[] = [];
  const same = (a: Point, b: Point): boolean => q(a.x) === q(b.x) && q(a.y) === q(b.y);
  for (const point of points) {
    const last = out[out.length - 1];
    if (last && same(last, point)) { if (point.corner) out[out.length - 1] = { ...last, corner: true }; continue; }
    out.push(point);
  }
  while (closed && out.length > 1 && same(out[0]!, out[out.length - 1]!)) out.pop();
  return out;
}

/** The curve through `points`; null for fewer than two distinct points. A closed curve needs three. */
export function curvatureSubpath(points: readonly CurvaturePoint[], closed: boolean): SubpathV1 | null {
  const p = distinct(points, closed);
  const n = p.length;
  if (n < 2) return null;
  const loop = closed && n > 2;
  const smooth = (i: number): boolean => !p[i]!.corner && (loop || (i > 0 && i < n - 1));
  // A third of the Bézier tangent, never longer than half of the chord it belongs to (long neighbours would make loops).
  const handle = (i: number, chord: number): Point => {
    const h = scale(sub(p[(i + 1) % n]!, p[(i + n - 1) % n]!), 1 / 6);
    const length = dist(h, { x: 0, y: 0 });
    return length > chord / 2 && length > 0 ? scale(h, chord / 2 / length) : h;
  };
  const pieces: Piece[] = [];
  for (let i = 0; i < (loop ? n : n - 1); i++) {
    const j = (i + 1) % n;
    const a = p[i]!; const b = p[j]!;
    const chord = dist(a, b);
    if (!smooth(i) && !smooth(j)) { pieces.push({ kind: 'line', from: a, to: b }); continue; }
    let c1 = smooth(i) ? add(a, handle(i, chord)) : a;
    let c2 = smooth(j) ? sub(b, handle(j, chord)) : b;
    if (!smooth(i)) c1 = lerp(a, c2, 0.5);
    if (!smooth(j)) c2 = lerp(b, c1, 0.5);
    pieces.push({ kind: 'cubics', cubics: [{ p0: a, p1: c1, p2: c2, p3: b }] });
  }
  return subpathOf(p[0]!, pieces, loop);
}

/** The path node in the set's style (filled sets fill a closed curve, as for freehand strokes); null when there is nothing to draw. */
export function curvatureNode(points: readonly CurvaturePoint[], closed = false, options: SketchOptions = {}): SketchNode | null {
  const subpath = curvatureSubpath(points, closed);
  return subpath && subpath.segments.length ? pathNode(subpath, resolveSketchOptions(options)) : null;
}
