// Endpoint snapping: existing stroke ends (joins), then keyline guides, then the grid.
import type { SketchNode, Point, ResolvedSketchOptions, SketchSnap } from './types.js';
import { nearestGuide, type KeylineGuides } from './guides.js';
import { dist } from './vec.js';

/** Round to the nearest multiple of `step` (ties away from zero, as Math.round does for positive values, mirrored). */
export function snapValue(value: number, step: number): number {
  const k = value / step;
  const r = k < 0 ? -Math.round(-k) : Math.round(k);
  const out = r * step;
  return out === 0 ? 0 : out;
}

/** A point on a 45° guide with its x rounded to the grid (y follows the guide). */
function onDiagonal(q: Point, line: { x1: number; y1: number; x2: number; y2: number }, step: number): Point {
  const x = snapValue(q.x, step);
  const slope = (line.y2 - line.y1) / (line.x2 - line.x1);
  return { x, y: line.y1 + (x - line.x1) * slope };
}

export function snapToGrid(p: Point, step: number): Point {
  return { x: snapValue(p.x, step), y: snapValue(p.y, step) };
}

/**
 * Snap one free end. Priority: an existing stroke end within the endpoint radius (the strokes join), then a guide within the
 * guide radius and nearer than the nearest grid point (a straight guide still rounds the coordinate along it to the grid), then
 * the grid. A shape's `vertex` never joins a stroke end and never snaps to the keyline circle (corners belong on lines).
 */
export function snapPoint(p: Point, at: SketchSnap['at'], options: ResolvedSketchOptions, guides: KeylineGuides, role: 'end' | 'vertex' = 'end'): { point: Point; snap: SketchSnap | null } {
  const joins = role === 'end';
  const { endpoints, guides: guideOptions, grid } = options.snap;
  if (joins && endpoints.enabled) {
    let best = -1; let bestDistance = endpoints.radius;
    endpoints.points.forEach((q, i) => {
      if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) return;
      const d = dist(p, q);
      if (d <= bestDistance && (best < 0 || d < bestDistance)) { best = i; bestDistance = d; }
    });
    if (best >= 0) {
      const q = endpoints.points[best]!;
      return { point: { x: q.x, y: q.y }, snap: { at, target: 'endpoint', endpoint: best, from: p, to: { x: q.x, y: q.y } } };
    }
  }
  const gridPoint = grid.enabled ? snapToGrid(p, grid.step) : null;
  if (guideOptions.enabled) {
    const guide = nearestGuide(p, guides, guideOptions.radius, joins);
    // A guide wins only when it is nearer than the nearest grid point, so shapes stay on the grid where both are close.
    if (guide && (!gridPoint || guide.direction === 'point' || dist(p, guide.point) < dist(p, gridPoint))) {
      let q = guide.point;
      if (grid.enabled && guide.direction === 'horizontal') q = { x: snapValue(q.x, grid.step), y: q.y };
      if (grid.enabled && guide.direction === 'vertical') q = { x: q.x, y: snapValue(q.y, grid.step) };
      if (grid.enabled && guide.direction === 'diagonal') q = onDiagonal(q, guide.line!, grid.step);
      return { point: q, snap: { at, target: 'guide', guide: guide.id, from: p, to: q } };
    }
  }
  if (gridPoint) return { point: gridPoint, snap: { at, target: 'grid', from: p, to: gridPoint } };
  return { point: p, snap: null };
}

/**
 * The free ends of existing nodes, for `snap.endpoints.points`: open path subpaths, lines and open polylines. Nodes with a
 * transform are skipped (their ends are not in icon units).
 */
export function strokeEndpoints(nodes: readonly (SketchNode | { type: string; transform?: unknown })[]): Point[] {
  const out: Point[] = [];
  for (const node of nodes as readonly SketchNode[]) {
    if (node.transform) continue;
    if (node.type === 'line') out.push({ x: node.x1, y: node.y1 }, { x: node.x2, y: node.y2 });
    else if (node.type === 'polyline' && !node.closed && node.points.length >= 4) {
      out.push({ x: node.points[0]!, y: node.points[1]! }, { x: node.points[node.points.length - 2]!, y: node.points[node.points.length - 1]! });
    } else if (node.type === 'path') {
      for (const sub of node.path) {
        if (sub.closed) continue;
        out.push({ x: sub.start[0], y: sub.start[1] });
        const last = sub.segments[sub.segments.length - 1];
        if (last) out.push({ x: last.to[0], y: last.to[1] });
      }
    }
  }
  return out;
}
