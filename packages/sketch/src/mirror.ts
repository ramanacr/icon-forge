// D4 symmetry: a node mirrored about the icon's centre lines. Geometry is mirrored in place; a node with a transform gets the
// reflection composed onto it. Only + − × ÷ (ADR-037, determinism).
import type { MatrixV1, SegmentV1, SubpathV1 } from '@iconforge/project-model';
import { q } from './output.js';
import type { Point, SketchNode } from './types.js';

/** `vertical` mirrors left and right (about the vertical centre line), `horizontal` top and bottom, `both` both ways. */
export type Symmetry = 'none' | 'vertical' | 'horizontal' | 'both';
export const SYMMETRIES: readonly Symmetry[] = ['none', 'vertical', 'horizontal', 'both'];
export type Axis = 'vertical' | 'horizontal';

/** Ends closer than this are the same: a shape drawn across the axis is not drawn a second time on top of itself. */
const SAME = 0.05;

export function mirrorPoint(p: Point, axis: Axis, centre: Point): Point {
  return axis === 'vertical' ? { x: q(2 * centre.x - p.x), y: p.y } : { x: p.x, y: q(2 * centre.y - p.y) };
}

export function mirrorNode(node: SketchNode, axis: Axis, centre: Point): SketchNode {
  const vertical = axis === 'vertical';
  const flip = (x: number, y: number): [number, number] => {
    const p = mirrorPoint({ x, y }, axis, centre);
    return [p.x, p.y];
  };
  if (node.transform) {
    const [a, b, c, d, e, f] = node.transform;
    const matrix: MatrixV1 = vertical ? [q(-a, 6), b, q(-c, 6), d, q(2 * centre.x - e), f] : [a, q(-b, 6), c, q(-d, 6), e, q(2 * centre.y - f)];
    return { ...node, transform: matrix };
  }
  if (node.type === 'line') {
    const [x1, y1] = flip(node.x1, node.y1); const [x2, y2] = flip(node.x2, node.y2);
    return { ...node, x1, y1, x2, y2 };
  }
  if (node.type === 'polyline') {
    const points: number[] = [];
    for (let i = 0; i + 1 < node.points.length; i += 2) points.push(...flip(node.points[i]!, node.points[i + 1]!));
    return { ...node, points };
  }
  if (node.type === 'rect') return vertical ? { ...node, x: q(2 * centre.x - node.x - node.width) } : { ...node, y: q(2 * centre.y - node.y - node.height) };
  if (node.type === 'ellipse') return vertical ? { ...node, cx: q(2 * centre.x - node.cx) } : { ...node, cy: q(2 * centre.y - node.cy) };
  if (node.type === 'path') {
    const segment = (s: SegmentV1): SegmentV1 => s.k === 'L' ? { k: 'L', to: flip(...s.to) }
      : s.k === 'Q' ? { k: 'Q', c: flip(...s.c), to: flip(...s.to) }
        : { k: 'C', c1: flip(...s.c1), c2: flip(...s.c2), to: flip(...s.to) };
    return { ...node, path: node.path.map((sub: SubpathV1) => ({ start: flip(...sub.start), closed: sub.closed, segments: sub.segments.map(segment) })) };
  }
  return node;
}

/** The points that fix what a node looks like, in icon units. */
function outlinePoints(node: SketchNode): Point[] {
  const m = node.transform ?? [1, 0, 0, 1, 0, 0];
  const out: Point[] = [];
  const push = (x: number, y: number): void => { out.push({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] }); };
  const box = (x: number, y: number, w: number, h: number): void => { push(x, y); push(x + w, y); push(x + w, y + h); push(x, y + h); };
  if (node.type === 'line') { push(node.x1, node.y1); push(node.x2, node.y2); }
  else if (node.type === 'polyline') for (let i = 0; i + 1 < node.points.length; i += 2) push(node.points[i]!, node.points[i + 1]!);
  else if (node.type === 'rect') box(node.x, node.y, node.width, node.height);
  else if (node.type === 'ellipse') box(node.cx - node.rx, node.cy - node.ry, 2 * node.rx, 2 * node.ry);
  else if (node.type === 'path') {
    for (const sub of node.path) {
      push(...sub.start);
      for (const s of sub.segments) {
        if (s.k === 'Q') push(...s.c);
        if (s.k === 'C') { push(...s.c1); push(...s.c2); }
        push(...s.to);
      }
    }
  }
  return out;
}

function sameShape(a: SketchNode, b: SketchNode): boolean {
  const left = outlinePoints(a); const right = outlinePoints(b);
  const covered = (from: readonly Point[], to: readonly Point[]): boolean =>
    from.every(p => to.some(other => (p.x - other.x) * (p.x - other.x) + (p.y - other.y) * (p.y - other.y) <= SAME * SAME));
  return left.length === right.length && covered(left, right) && covered(right, left);
}

/** The node and its mirror images, the node itself first. An image that would lie on one already there is left out. */
export function symmetryNodes(node: SketchNode, symmetry: Symmetry, centre: Point): SketchNode[] {
  const out: SketchNode[] = [node];
  const add = (next: SketchNode): void => { if (!out.some(other => sameShape(other, next))) out.push(next); };
  if (symmetry === 'vertical' || symmetry === 'both') add(mirrorNode(node, 'vertical', centre));
  if (symmetry === 'horizontal' || symmetry === 'both') for (const source of [...out]) add(mirrorNode(source, 'horizontal', centre));
  return out;
}
