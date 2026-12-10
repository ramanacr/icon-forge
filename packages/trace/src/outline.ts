// Emission: turn the planned pieces of one loop into a closed list of line and cubic segments in source-pixel coordinates.
import type { VertexShape } from './corners.js';
import type { Piece } from './merge.js';
import type { Point, TraceSegment, TracedPath } from './types.js';

/** `corner` is the polygon vertex index when the step ends on a sharp corner, else -1. */
interface Step { kind: 'line' | 'cubic'; c1: Point; c2: Point; to: Point; corner: number }

const ORIGIN: Point = Object.freeze({ x: 0, y: 0 });

/**
 * Build the closed outline. Between two corners the shared edge midpoint is skipped (the three points are collinear by
 * construction). When the loop has corners it starts at the lowest-numbered one, so no node sits mid-edge. Holes are
 * reversed so that the outline is also correct under the nonzero fill rule. `scale` maps traced pixels to source pixels.
 */
export function emitOutline(shapes: readonly VertexShape[], pieces: readonly Piece[], hole: boolean, area: number,
  scale: number): TracedPath {
  const map = (x: number, y: number): Point => ({ x: x * scale, y: y * scale });
  const steps: Step[] = [];
  for (let index = 0; index < pieces.length; index++) {
    const piece = pieces[index]!;
    if (piece.kind === 'corner') {
      const s = shapes[piece.vertex]!;
      steps.push({ kind: 'line', c1: ORIGIN, c2: ORIGIN, to: map(s.ax, s.ay), corner: piece.vertex });
      const next = pieces[index + 1 === pieces.length ? 0 : index + 1]!;
      if (next.kind !== 'corner') steps.push({ kind: 'line', c1: ORIGIN, c2: ORIGIN, to: map(s.toX, s.toY), corner: -1 });
    } else {
      steps.push({ kind: 'cubic', c1: map(piece.c1x, piece.c1y), c2: map(piece.c2x, piece.c2y), to: map(piece.endX, piece.endY),
        corner: -1 });
    }
  }
  let firstCorner = -1;
  for (let index = 0; index < steps.length; index++) {
    if (steps[index]!.corner >= 0 && (firstCorner < 0 || steps[index]!.corner < steps[firstCorner]!.corner)) firstCorner = index;
  }
  const ordered = firstCorner < 0 ? steps : [...steps.slice(firstCorner + 1), ...steps.slice(0, firstCorner + 1)];
  const closed = hole ? reverseClosed(ordered) : ordered;
  const start = closed[closed.length - 1]!.to;
  const body = closed[closed.length - 1]!.kind === 'line' ? closed.slice(0, -1) : closed;
  const segments: TraceSegment[] = body.map(step => step.kind === 'line'
    ? { kind: 'line', to: step.to }
    : { kind: 'cubic', c1: step.c1, c2: step.c2, to: step.to });
  return { hole, area: area * scale * scale, start, segments };
}

/** Reverse a closed step list whose last step ends at its start point. */
function reverseClosed(steps: readonly Step[]): Step[] {
  const n = steps.length;
  const out: Step[] = [];
  for (let k = n - 1; k >= 0; k--) {
    const target = steps[k === 0 ? n - 1 : k - 1]!.to;
    const step = steps[k]!;
    out.push({ kind: step.kind, c1: step.c2, c2: step.c1, to: target, corner: -1 });
  }
  return out;
}
