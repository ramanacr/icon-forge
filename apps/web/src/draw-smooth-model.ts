// The smooth drawing tools' logic without Angular or the DOM (ADR-037, D4): the curvature pen's points, what a brush drag, a shape
// builder gesture and a stroke change turn into as editing commands, and picking shapes on the canvas.
import { fillPath, transformPath } from '@iconforge/geometry';
import { quantize, type DesignSystemV1, type LineCap, type LineJoin, type MatrixV1, type PathDataV1, type SceneNodeV1,
  type SubpathV1 } from '@iconforge/project-model';
import { relaxPath, type CurvaturePoint } from '@iconforge/sketch/tools';
import { addEdit, removeEdit, type DrawEdit, type Point } from './draw-model.js';
import type { RegionChange, RegionShape } from './draw-regions.js';

// ------------------------------------------------------------------------------------------------------- curvature pen

export const LONG_PRESS_MS = 500;
export const DOUBLE_TAP_MS = 400;

export interface Tap { point: Point; downAt: number; upAt: number; alt: boolean; moved: boolean }
export type TapResult = 'point' | 'corner' | 'toggled' | 'finish' | 'close';

/** The points of one curve being clicked out. `reach` is how near (in units) counts as "on that point". */
export class CurvatureDraft {
  points: CurvaturePoint[] = [];
  private lastUp = Number.NEGATIVE_INFINITY;

  tap({ point, downAt, upAt, alt, moved }: Tap, reach: number): TapResult {
    const corner = alt || (!moved && upAt - downAt >= LONG_PRESS_MS);
    const near = (other: Point): boolean => (other.x - point.x) * (other.x - point.x) + (other.y - point.y) * (other.y - point.y) <= reach * reach;
    const last = this.points.at(-1);
    const double = !corner && !!last && near(last) && downAt - this.lastUp < DOUBLE_TAP_MS;
    this.lastUp = upAt;
    if (double) return 'finish';
    if (!corner && this.points.length >= 3 && near(this.points[0]!)) return 'close';
    const index = corner ? this.points.findIndex(near) : -1;
    if (index >= 0) {
      this.points = this.points.map((p, i) => i === index ? { ...p, corner: !p.corner } : p);
      return 'toggled';
    }
    this.points = [...this.points, corner ? { x: point.x, y: point.y, corner: true } : { x: point.x, y: point.y }];
    return corner ? 'corner' : 'point';
  }

  removeLast(): void { this.points = this.points.slice(0, -1); this.lastUp = Number.NEGATIVE_INFINITY; }
}

// -------------------------------------------------------------------------------------------------------- smooth brush

/** Edits that swap some layers for new versions of themselves at the same places (one transaction, one undo step). */
function swapEdits(iconId: string, nodes: readonly SceneNodeV1[], next: ReadonlyMap<string, readonly SceneNodeV1[]>): DrawEdit[] {
  if (!next.size) return [];
  const edits: DrawEdit[] = [removeEdit(iconId, [...next.keys()])];
  nodes.flatMap(node => next.get(node.id) ?? [node]).forEach((node, index) => {
    if ([...next.values()].some(list => list.includes(node))) edits.push(addEdit(iconId, index, node));
  });
  return edits;
}

function inverse([a, b, c, d, e, f]: MatrixV1): ((p: Point) => Point) | null {
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-9) return null;
  return p => ({ x: (d * (p.x - e) - c * (p.y - f)) / det, y: (a * (p.y - f) - b * (p.x - e)) / det });
}

function pathOfPolyline(node: Extract<SceneNodeV1, { type: 'polyline' }>): PathDataV1 {
  const segments: SubpathV1['segments'] = [];
  for (let i = 2; i + 1 < node.points.length; i += 2) segments.push({ k: 'L', to: [node.points[i]!, node.points[i + 1]!] });
  return [{ start: [node.points[0]!, node.points[1]!], segments, closed: node.closed }];
}

/** One drag of the smooth brush (in icon units): the drawn paths under it are relaxed there; a touched polyline becomes a path. */
export function brushEdits(iconId: string, nodes: readonly SceneNodeV1[], brush: readonly Point[], radius: number): DrawEdit[] {
  const next = new Map<string, SceneNodeV1[]>();
  for (const node of nodes) {
    if (!node.visible || node.locked || (node.type !== 'path' && node.type !== 'polyline')) continue;
    const back = node.transform ? inverse(node.transform) : (p: Point) => p;
    if (!back) continue;
    const [a, b, c, d] = node.transform ?? [1, 0, 0, 1];
    const scale = Math.sqrt(Math.abs(a * d - b * c));
    const path = node.type === 'path' ? node.path : pathOfPolyline(node);
    const relaxed = relaxPath(path, brush.map(back), { radius: radius / scale });
    if (!relaxed) continue;
    if (node.type === 'path') next.set(node.id, [{ ...node, path: relaxed }]);
    else {
      const { points: _points, closed: _closed, type: _type, ...rest } = node;
      next.set(node.id, [{ ...rest, type: 'path', path: relaxed, fillRule: 'nonzero' }]);
    }
  }
  return swapEdits(iconId, nodes, next);
}

// ------------------------------------------------------------------------------------------------------- shape builder

/** The layers the shape builder can work on: visible, unlocked, closed shapes. */
export function closedShapes(nodes: readonly SceneNodeV1[]): RegionShape[] {
  return nodes.flatMap(node => {
    if (!node.visible || node.locked) return [];
    const closed = node.type === 'rect' || node.type === 'ellipse' || (node.type === 'polyline' && node.closed && node.points.length >= 6)
      || (node.type === 'path' && node.path.length > 0 && node.path.every(subpath => subpath.closed && subpath.segments.length > 0));
    if (!closed) return [];
    const shape = fillPath(node);
    if (!shape.path.length) return [];
    return [{ id: node.id, path: node.transform ? transformPath(shape.path, node.transform) : shape.path, fillRule: shape.fillRule }];
  });
}

/** The look a result keeps from the shape it came from. The geometry is already in icon units, so no transform. */
function styled(source: SceneNodeV1, id: string, path: PathDataV1): SceneNodeV1 {
  const { name, opacity, role } = source;
  return { id, type: 'path', visible: true, locked: false, path, fillRule: 'nonzero',
    ...(name === undefined ? {} : { name }), ...(opacity === undefined ? {} : { opacity }), ...(role === undefined ? {} : { role }),
    ...('fill' in source && source.fill ? { fill: source.fill } : {}), ...('stroke' in source && source.stroke ? { stroke: source.stroke } : {}) };
}

/** The new shape takes the place and style of the backmost shape it came from; what is left of each shape stays where it was. */
export function regionEdits(iconId: string, nodes: readonly SceneNodeV1[], change: RegionChange, newId: () => string): DrawEdit[] {
  const affected = nodes.filter(node => change.affected.includes(node.id));
  const next = new Map<string, SceneNodeV1[]>(affected.map(node => [node.id, []]));
  if (change.merged?.length && affected[0]) next.get(affected[0].id)!.push(styled(affected[0], newId(), change.merged));
  for (const { id, path } of change.remainders) {
    const source = affected.find(node => node.id === id);
    if (source) next.get(id)!.push(styled(source, id, path));
  }
  return swapEdits(iconId, nodes, next);
}

// ------------------------------------------------------------------------------------------------------ stroke editing

export type StrokedNode = Extract<SceneNodeV1, { stroke?: unknown }>;
export const stroked = (node: SceneNodeV1): boolean => 'stroke' in node && !!node.stroke && node.stroke.paint.kind !== 'none';

export const WIDTH_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
/** The widths offered: the set's own and a few steps around it, so a drawing stays in proportion with its set. */
export function widthChoices(designSystem: DesignSystemV1): number[] {
  return [...new Set(WIDTH_STEPS.map(step => quantize(step * designSystem.stroke.width)))].filter(width => width > 0 && width <= 8);
}

export type StrokeChange = { width: number } | { cap: LineCap } | { join: LineJoin } | 'set';

/** `node.update setStroke` for each selected layer with a visible stroke that the change would alter. */
export function strokeEdits(iconId: string, nodes: readonly SceneNodeV1[], ids: ReadonlySet<string>, change: StrokeChange,
  designSystem: DesignSystemV1): DrawEdit[] {
  const { width, cap, join, miterLimit } = designSystem.stroke;
  return nodes.flatMap((node): DrawEdit[] => {
    if (!ids.has(node.id) || node.locked || !stroked(node)) return [];
    const before = (node as StrokedNode).stroke!;
    const after = { ...before, ...(change === 'set' ? { width, cap, join, miterLimit } : change) };
    if (after.width === before.width && after.cap === before.cap && after.join === before.join && after.miterLimit === before.miterLimit) return [];
    return [{ type: 'node.update', payload: { iconId, nodeId: node.id, ops: [{ op: 'setStroke', stroke: after }] } }];
  });
}
