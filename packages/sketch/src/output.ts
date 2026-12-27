// Output: model node data styled with the set's stroke, coordinates quantised to the project quantum (0.001).
import type { MatrixV1, PaintV1, SegmentV1, StrokeV1, SubpathV1 } from '@iconforge/project-model';
import type { Cubic } from './fit.js';
import type { Point, ResolvedSketchOptions, SketchNode } from './types.js';

/**
 * Round to 3 decimals (coordinates) or 6 (a transform's linear part). The result is the double nearest k / 10^places, which
 * the model's `quantize` leaves unchanged, so the validators accept it.
 */
export function q(value: number, places: 3 | 6 = 3): number {
  const factor = places === 3 ? 1000 : 1000000;
  const r = Math.round(value * factor) / factor;
  return r === 0 ? 0 : r;
}

const qp = (p: Point): [number, number] => [q(p.x), q(p.y)];

export function strokeOf(options: ResolvedSketchOptions): StrokeV1 {
  const s = options.style.stroke;
  return { paint: structuredPaint(options.style.paint), width: q(s.width), cap: s.cap, join: s.join, miterLimit: s.miterLimit };
}

function structuredPaint(paint: PaintV1): PaintV1 {
  return paint.kind === 'none' ? { kind: 'none' } : paint.kind === 'token' ? { kind: 'token', token: paint.token } : { kind: 'color', value: paint.value };
}

/** Fill and stroke for a node: open strokes and outline closed strokes are stroked with no fill; filled closed strokes have no stroke. */
export function paintFor(options: ResolvedSketchOptions, closed: boolean): { fill: PaintV1; stroke?: StrokeV1 } {
  if (closed && options.closedStrokes === 'fill') return { fill: structuredPaint(options.style.paint) };
  return { fill: { kind: 'none' }, stroke: strokeOf(options) };
}

/** A path piece: a straight run or fitted cubics. */
export type Piece = { kind: 'line'; from: Point; to: Point } | { kind: 'cubics'; cubics: Cubic[] };

/** Build one subpath from pieces, quantised; segments that quantise to nothing are dropped. */
export function subpathOf(start: Point, pieces: readonly Piece[], closed: boolean): SubpathV1 {
  const s = qp(start);
  const segments: SegmentV1[] = [];
  let at = s;
  const same = (a: [number, number], b: [number, number]): boolean => a[0] === b[0] && a[1] === b[1];
  for (const piece of pieces) {
    if (piece.kind === 'line') {
      const to = qp(piece.to);
      if (!same(to, at)) { segments.push({ k: 'L', to }); at = to; }
    } else {
      for (const c of piece.cubics) {
        const c1 = qp(c.p1); const c2 = qp(c.p2); const to = qp(c.p3);
        if (same(to, at) && same(c1, at) && same(c2, at)) continue;
        segments.push({ k: 'C', c1, c2, to });
        at = to;
      }
    }
  }
  // A closed subpath ends where it starts; the closing segment is implicit when its last segment is a line to the start.
  if (closed) {
    const last = segments[segments.length - 1];
    if (last && last.k === 'L' && same(last.to, s)) segments.pop();
  }
  return { start: s, segments, closed };
}

export function pathNode(subpath: SubpathV1, options: ResolvedSketchOptions): SketchNode {
  return { type: 'path', visible: true, locked: false, path: [subpath], fillRule: 'nonzero', ...paintFor(options, subpath.closed) };
}

export function lineNode(a: Point, b: Point, options: ResolvedSketchOptions): SketchNode {
  return { type: 'line', visible: true, locked: false, x1: q(a.x), y1: q(a.y), x2: q(b.x), y2: q(b.y), stroke: strokeOf(options) };
}

export function polylineNode(points: readonly Point[], closed: boolean, options: ResolvedSketchOptions): SketchNode {
  const flat: number[] = [];
  for (const p of points) flat.push(q(p.x), q(p.y));
  return { type: 'polyline', visible: true, locked: false, points: flat, closed, ...paintFor(options, closed) };
}

/** A rotation about the origin followed by a move to (cx, cy); `dir` is the unit x axis of the rotated frame. */
export function rotation(dir: Point, centre: Point): MatrixV1 {
  return [q(dir.x, 6), q(dir.y, 6), q(-dir.y, 6), q(dir.x, 6), q(centre.x), q(centre.y)];
}

export function rectNode(x: number, y: number, width: number, height: number, radius: number, options: ResolvedSketchOptions, transform?: MatrixV1): SketchNode {
  const r = q(radius);
  return { type: 'rect', visible: true, locked: false, ...(transform ? { transform } : {}), x: q(x), y: q(y), width: q(width), height: q(height),
    rx: r, ry: r, ...paintFor(options, true) };
}

export function ellipseNode(cx: number, cy: number, rx: number, ry: number, options: ResolvedSketchOptions, transform?: MatrixV1): SketchNode {
  return { type: 'ellipse', visible: true, locked: false, ...(transform ? { transform } : {}), cx: q(cx), cy: q(cy), rx: q(rx), ry: q(ry), ...paintFor(options, true) };
}

/** A tap: a dot the size of the stroke width, filled with the stroke paint. */
export function dotNode(p: Point, options: ResolvedSketchOptions): SketchNode {
  const r = q(options.style.stroke.width / 2);
  return { type: 'ellipse', visible: true, locked: false, cx: q(p.x), cy: q(p.y), rx: r, ry: r, fill: structuredPaint(options.style.paint) };
}
