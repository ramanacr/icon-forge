// The Draw screen's logic without Angular or the DOM (ADR-037, D2): pointer collection with palm rejection, the sketch engine call for
// one finished stroke, the editing commands it turns into, eraser hit testing and the words that announce what happened.
import { instantiateComponentNodes, type DesignSystemV1, type MatrixV1, type ProjectV1, type SceneNodeV1, type SubpathV1, type LineCap,
  type LineJoin, type IconV1,
  type PathDataV1, type StrokeV1 } from '@iconforge/project-model';
import { defaultSafeArea, fitStroke, sketchStyleFromDesignSystem, strokeEndpoints, SHAPE_KINDS, type KeylineGuides, type ShapeKind,
  type SketchNode, type SketchOptions, type SketchResult, type SketchSample, type SketchStyle } from '@iconforge/sketch';

export type ViewBox = [number, number, number, number];
export interface Point { x: number; y: number }

// --------------------------------------------------------------------------------------------------------------- pointers

/** A touch that starts within this long after the pen was last seen is the hand resting on the screen, not a stroke. */
export const PEN_IDLE_MS = 700;

/** The part of a PointerEvent the collector reads, so tests can pass plain objects. */
export interface PointerInput {
  pointerId: number; pointerType: string; isPrimary?: boolean; button: number; timeStamp: number; clientX: number; clientY: number;
  getCoalescedEvents?: () => PointerInput[];
}

/** Client pixels to viewBox-local grid units (`preserveAspectRatio` "xMidYMid meet"), clamped to the canvas. */
export function clientToGrid(rect: { left: number; top: number; width: number; height: number }, viewBox: ViewBox): (x: number, y: number) => Point {
  const scale = Math.min(rect.width / viewBox[2], rect.height / viewBox[3]) || 1;
  const left = rect.left + (rect.width - viewBox[2] * scale) / 2;
  const top = rect.top + (rect.height - viewBox[3] * scale) / 2;
  const clamp = (value: number, max: number): number => Math.min(max, Math.max(0, value));
  return (x, y) => ({ x: clamp((x - left) / scale, viewBox[2]), y: clamp((y - top) / scale, viewBox[3]) });
}

type Mapping = (x: number, y: number) => Point;

/**
 * Turns pointer events into one stroke at a time. Only one pointer draws; while a pen is down, or was seen within `PEN_IDLE_MS`,
 * touches are ignored (palm rejection), and a pen that lands while a touch is drawing takes over (the touch was the palm).
 * A second finger (pinch, two-finger pan) drops the stroke the first one was drawing, and no touch draws until the fingers lift.
 * Coalesced events are used where the browser has them. Pressure is not read: the set style fixes the width (ADR-037).
 */
export class StrokeInput {
  private active: { id: number; type: string; map: Mapping; samples: SketchSample[] } | null = null;
  private penAt = Number.NEGATIVE_INFINITY;
  private readonly touches = new Set<number>();

  get drawing(): boolean { return this.active !== null; }
  get samples(): readonly SketchSample[] { return this.active?.samples ?? []; }

  down(event: PointerInput, map: Mapping): 'start' | 'cancel' | 'ignored' {
    const pen = event.pointerType === 'pen';
    if (pen) this.penAt = event.timeStamp;
    if (event.button !== 0) return 'ignored';
    if (event.pointerType === 'touch' && event.timeStamp - this.penAt < PEN_IDLE_MS) return 'ignored';
    if (event.pointerType === 'touch') {
      // A primary touch means no other finger is down, whatever an unseen `pointerup` left behind.
      if (event.isPrimary) this.touches.clear();
      this.touches.add(event.pointerId);
      if (this.touches.size > 1) {
        if (this.active?.type !== 'touch') return 'ignored';
        this.active = null;
        return 'cancel';
      }
    }
    if (this.active && !(pen && this.active.type === 'touch')) return 'ignored';
    this.active = { id: event.pointerId, type: event.pointerType, map, samples: [] };
    this.add(event);
    return 'start';
  }

  /** True when the event extended the current stroke. A hovering pen only refreshes the palm-rejection clock. */
  move(event: PointerInput): boolean {
    if (event.pointerType === 'pen') this.penAt = event.timeStamp;
    if (this.active?.id !== event.pointerId) return false;
    const events = event.getCoalescedEvents?.() ?? [];
    // Synthetic and some older events report no coalesced list: the event itself is the sample.
    for (const item of events.length ? events : [event]) this.add(item);
    return true;
  }

  /** The finished stroke, or null when this pointer was not drawing. */
  up(event: PointerInput): SketchSample[] | null {
    this.touches.delete(event.pointerId);
    if (event.pointerType === 'pen') this.penAt = event.timeStamp;
    if (this.active?.id !== event.pointerId) return null;
    this.add(event);
    const { samples } = this.active;
    this.active = null;
    return samples;
  }

  /** Drop the current stroke (pointercancel, Escape, a tool change). Returns whether there was one for this pointer. */
  cancel(pointerId?: number): boolean {
    if (pointerId !== undefined) this.touches.delete(pointerId);
    if (!this.active || (pointerId !== undefined && this.active.id !== pointerId)) return false;
    this.active = null;
    return true;
  }

  private add(event: PointerInput): void {
    const { samples, map } = this.active!;
    const point = map(event.clientX, event.clientY);
    const last = samples.at(-1);
    if (last && last.x === point.x && last.y === point.y) return;
    samples.push({ x: point.x, y: point.y, t: event.timeStamp });
  }
}

/** The raw stroke as SVG path data for the live preview (a single point is a zero-length line, which round caps show as a dot). */
export function previewPath(samples: readonly Point[]): string {
  const first = samples[0];
  if (!first) return '';
  const q = (value: number): number => Math.round(value * 100) / 100;
  let data = `M${q(first.x)} ${q(first.y)}`;
  if (samples.length === 1) return `${data}l0 0`;
  for (let i = 1; i < samples.length; i++) data += `L${q(samples[i]!.x)} ${q(samples[i]!.y)}`;
  return data;
}

// ------------------------------------------------------------------------------------------------------------ pen settings

export interface PenSettings {
  straighten: boolean; shapes: boolean; snapGrid: boolean; snapStrokes: boolean; snapGuides: boolean;
  smoothing: 0 | 1 | 2 | 3;
  /** Null: the set style's value. */
  width: number | null; cap: LineCap | null; join: LineJoin | null;
}

export const DEFAULT_PEN: PenSettings = { straighten: true, shapes: true, snapGrid: true, snapStrokes: true, snapGuides: true, smoothing: 2,
  width: null, cap: null, join: null };

/** The set style as this icon's canvas needs it, with the pen's own width, caps and joins where they were changed. */
export function penStyle(designSystem: DesignSystemV1, viewBox: ViewBox, pen: PenSettings): SketchStyle {
  const style = sketchStyleFromDesignSystem(designSystem);
  const [, , width, height] = viewBox;
  const setGrid = designSystem.grid.width === width && designSystem.grid.height === height;
  return { ...style, grid: { width, height }, safeArea: setGrid ? style.safeArea : defaultSafeArea(Math.min(width, height)),
    stroke: { ...style.stroke, width: pen.width ?? style.stroke.width, cap: pen.cap ?? style.stroke.cap, join: pen.join ?? style.stroke.join } };
}

/** What differs from the set style, for the note under the pen settings. */
export function styleDifferences(designSystem: DesignSystemV1, pen: PenSettings): string[] {
  const { width, cap, join } = designSystem.stroke;
  const out: string[] = [];
  if (pen.width !== null && pen.width !== width) out.push(`stroke width ${pen.width} (set: ${width})`);
  if (pen.cap !== null && pen.cap !== cap) out.push(`${pen.cap} caps (set: ${cap})`);
  if (pen.join !== null && pen.join !== join) out.push(`${pen.join} joins (set: ${join})`);
  return out;
}

export function sketchOptions(designSystem: DesignSystemV1, viewBox: ViewBox, nodes: readonly SceneNodeV1[], pen: PenSettings): SketchOptions {
  const local = nodes.filter(node => node.visible).map(node => shift(node, -viewBox[0], -viewBox[1]));
  return {
    style: penStyle(designSystem, viewBox, pen), smoothing: pen.smoothing,
    straighten: { enabled: pen.straighten },
    // "Straighten" off means no straight lines from the shape recogniser either.
    shapes: { enabled: pen.shapes, kinds: pen.straighten ? SHAPE_KINDS : SHAPE_KINDS.filter(kind => kind !== 'line') },
    snap: { grid: { enabled: pen.snapGrid }, endpoints: { enabled: pen.snapStrokes, points: strokeEndpoints(local) }, guides: { enabled: pen.snapGuides } },
  };
}

/** A node moved by (dx, dy) through its transform; the engine works from the viewBox origin, which is not always (0, 0). */
export function shift<T extends { transform?: MatrixV1 }>(node: T, dx: number, dy: number): T {
  if (dx === 0 && dy === 0) return node;
  const [a, b, c, d, e, f] = node.transform ?? [1, 0, 0, 1, 0, 0];
  const matrix: MatrixV1 = [a, b, c, d, e + dx, f + dy];
  if (matrix.every((value, index) => value === [1, 0, 0, 1, 0, 0][index])) {
    const { transform, ...rest } = node;
    void transform;
    return rest as T;
  }
  return { ...node, transform: matrix };
}

// ---------------------------------------------------------------------------------------------------- commands and words

export interface FittedStroke { result: SketchResult; node: SketchNode; freehand: SketchNode }

/** Run the sketch engine for one finished stroke against the icon as it is now. */
export function fitIconStroke(project: ProjectV1, icon: IconV1, samples: readonly SketchSample[], pen: PenSettings): FittedStroke | null {
  const result = fitStroke(samples, sketchOptions(project.designSystem, icon.viewBox, icon.nodes, pen));
  if (!result) return null;
  const place = (node: SketchNode): SketchNode => shift(node, icon.viewBox[0], icon.viewBox[1]);
  return { result, node: place(result.node), freehand: place(result.freehand) };
}

/** A Draw screen edit: the same command types the pen and shape tools send, wrapped in an envelope by the workspace. */
export type DrawEdit =
  | { type: 'node.add'; payload: { iconId: string; index: number; node: SceneNodeV1 } }
  | { type: 'node.remove'; payload: { iconId: string; nodeIds: string[] } }
  | { type: 'node.update'; payload: { iconId: string; nodeId: string; ops: { op: 'setStroke'; stroke: StrokeV1 }[] } }
  | { type: 'node.outlineStroke'; payload: { iconId: string; nodeIds: string[]; resultIds: string[]; results: PathDataV1[] } }
  | { type: 'icon.add'; payload: { icon: IconV1 } }
  | { type: 'icon.remove'; payload: { iconId: string } }
  | { type: 'icon.updateMetadata'; payload: { iconId: string; patch: { done: true | null } } };

export const addEdit = (iconId: string, index: number, node: SceneNodeV1): DrawEdit => ({ type: 'node.add', payload: { iconId, index, node } });
export const removeEdit = (iconId: string, nodeIds: string[]): DrawEdit => ({ type: 'node.remove', payload: { iconId, nodeIds } });
/** "Undo snap": swap the recognised nodes (one, or its mirror images) for the freehand fit at the same place, as one undo step. */
export const undoSnapEdits = (iconId: string, index: number, removeIds: string[], nodes: readonly SceneNodeV1[]): DrawEdit[] =>
  [removeEdit(iconId, removeIds), ...nodes.map((node, i) => addEdit(iconId, index + i, node))];

/** "Mark done" and its opposite (D3): one command, one undo step. */
export const doneEdit = (iconId: string, done: boolean): DrawEdit => ({ type: 'icon.updateMetadata', payload: { iconId, patch: { done: done ? true : null } } });

/** The layers Clear and the eraser may remove: top-level and unlocked. */
export const erasable = (nodes: readonly SceneNodeV1[]): SceneNodeV1[] => nodes.filter(node => !node.locked);

const KIND_NAMES: Record<ShapeKind, string> = { line: 'Straight line', arc: 'Arc', polyline: 'Polyline', circle: 'Circle', ellipse: 'Ellipse',
  rect: 'Rectangle', roundedRect: 'Rounded rectangle', triangle: 'Triangle', polygon: 'Polygon' };

export function describeStroke(result: SketchResult): string {
  const kind = result.recognized?.kind;
  const head = kind === 'line' ? 'Straight line added.' : kind ? `${KIND_NAMES[kind]} recognised and added.`
    : result.stats.segments === 0 ? 'Dot added.' : 'Freehand stroke added.';
  const targets = new Set(result.snaps.map(snap => snap.target));
  const snapped = [targets.has('guide') ? 'a guide' : '', targets.has('angle') ? 'a straight angle' : ''].filter(Boolean).join(' and ');
  return [head, targets.has('endpoint') ? 'Joined to another stroke.' : '', snapped ? `Snapped to ${snapped}.` : ''].filter(Boolean).join(' ');
}

// ------------------------------------------------------------------------------------------------------------- the eraser

interface Outline { lines: Point[][]; filled: boolean; evenOdd: boolean; half: number }

const at = (m: MatrixV1, x: number, y: number): Point => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
const times = (l: MatrixV1, r: MatrixV1): MatrixV1 => [l[0] * r[0] + l[2] * r[1], l[1] * r[0] + l[3] * r[1], l[0] * r[2] + l[2] * r[3],
  l[1] * r[2] + l[3] * r[3], l[0] * r[4] + l[2] * r[5] + l[4], l[1] * r[4] + l[3] * r[5] + l[5]];

function flattenSubpath(subpath: SubpathV1): [number, number][] {
  const out: [number, number][] = [subpath.start];
  let [x, y] = subpath.start;
  for (const segment of subpath.segments) {
    const [tx, ty] = segment.to;
    if (segment.k !== 'L') {
      const [ax, ay] = segment.k === 'Q' ? [x + (segment.c[0] - x) * 2 / 3, y + (segment.c[1] - y) * 2 / 3] : segment.c1;
      const [bx, by] = segment.k === 'Q' ? [tx + (segment.c[0] - tx) * 2 / 3, ty + (segment.c[1] - ty) * 2 / 3] : segment.c2;
      for (let step = 1; step < 16; step++) {
        const s = step / 16; const r = 1 - s;
        out.push([r * r * r * x + 3 * r * r * s * ax + 3 * r * s * s * bx + s * s * s * tx,
          r * r * r * y + 3 * r * r * s * ay + 3 * r * s * s * by + s * s * s * ty]);
      }
    }
    out.push([tx, ty]);
    x = tx; y = ty;
  }
  if (subpath.closed) out.push(subpath.start);
  return out;
}

/** The node as polylines in icon units; groups and component instances are flattened into their parts. */
function outlines(project: ProjectV1, node: SceneNodeV1, parent: MatrixV1): Outline[] {
  if (!node.visible) return [];
  const matrix = node.transform ? times(parent, node.transform) : parent;
  if (node.type === 'group') return node.children.flatMap(child => outlines(project, child, matrix));
  if (node.type === 'instance') return instantiateComponentNodes(project, node).flatMap(child => outlines(project, child, matrix));
  let lines: [number, number][][];
  if (node.type === 'path') lines = node.path.map(flattenSubpath);
  else if (node.type === 'line') lines = [[[node.x1, node.y1], [node.x2, node.y2]]];
  else if (node.type === 'rect') {
    const right = node.x + node.width; const bottom = node.y + node.height;
    lines = [[[node.x, node.y], [right, node.y], [right, bottom], [node.x, bottom], [node.x, node.y]]];
  } else if (node.type === 'ellipse') {
    lines = [Array.from({ length: 49 }, (_, i): [number, number] =>
      [node.cx + node.rx * Math.cos(i * Math.PI / 24), node.cy + node.ry * Math.sin(i * Math.PI / 24)])];
  } else {
    const points: [number, number][] = [];
    for (let i = 0; i + 1 < node.points.length; i += 2) points.push([node.points[i]!, node.points[i + 1]!]);
    if (node.closed && points.length) points.push(points[0]!);
    lines = [points];
  }
  const fill = node.type === 'line' ? undefined : node.fill;
  const scale = Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));
  return [{ lines: lines.map(line => line.map(([x, y]) => at(matrix, x, y))), filled: !!fill && fill.kind !== 'none',
    evenOdd: node.type === 'path' && node.fillRule === 'evenodd', half: node.stroke ? node.stroke.width * scale / 2 : 0 }];
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x; const dy = b.y - a.y; const length = dx * dx + dy * dy;
  const t = length > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  const x = p.x - a.x - t * dx; const y = p.y - a.y - t * dy;
  return Math.sqrt(x * x + y * y);
}

function inside(p: Point, outline: Outline): boolean {
  let winding = 0; let crossings = 0;
  for (const line of outline.lines) {
    for (let i = 0; i < line.length; i++) {
      const a = line[i]!; const b = line[(i + 1) % line.length]!;
      if ((a.y <= p.y) === (b.y <= p.y)) continue;
      if (a.x + (p.y - a.y) / (b.y - a.y) * (b.x - a.x) <= p.x) continue;
      crossings++;
      winding += b.y > a.y ? 1 : -1;
    }
  }
  return outline.evenOdd ? crossings % 2 === 1 : winding !== 0;
}

/** Ids of the erasable top-level layers the eraser touches between `from` and `to` (equal for a tap). */
export function hitNodes(project: ProjectV1, nodes: readonly SceneNodeV1[], from: Point, to: Point, radius: number): string[] {
  const distance = Math.sqrt((to.x - from.x) ** 2 + (to.y - from.y) ** 2);
  const steps = Math.max(1, Math.ceil(distance / (radius / 2)));
  const points = Array.from({ length: steps + 1 }, (_, i) => ({ x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps }));
  return erasable(nodes).filter(node => outlines(project, node, [1, 0, 0, 1, 0, 0]).some(outline => points.some(p =>
    (outline.filled && inside(p, outline))
    || outline.lines.some(line => line.some((a, i) => segmentDistance(p, a, line[i + 1] ?? a) <= radius + outline.half))))).map(node => node.id);
}

// ----------------------------------------------------------------------------------------------------------------- guides

export interface GuideLabel { text: string; x: number; y: number; anchor: 'start' | 'middle' | 'end' }

/** A name for each keyline guide, placed where the shapes do not share an edge. `size` is the label text size in grid units. */
export function guideLabels(guides: KeylineGuides, size: number): GuideLabel[] {
  const [safe, square, portrait, landscape] = guides.rects;
  const circle = guides.circles[0]!;
  const pad = size * 0.3;
  return [
    { text: 'safe area', x: safe!.x + pad, y: safe!.y + size, anchor: 'start' },
    { text: 'centre', x: guides.centre.x + pad, y: size, anchor: 'start' },
    { text: 'circle', x: circle.cx, y: circle.cy + circle.r - pad, anchor: 'middle' },
    { text: 'square', x: square!.x + pad, y: square!.y + square!.height - pad, anchor: 'start' },
    { text: 'portrait', x: portrait!.x + portrait!.width - pad, y: portrait!.y + size, anchor: 'end' },
    { text: 'landscape', x: landscape!.x + landscape!.width - pad, y: landscape!.y + landscape!.height - pad, anchor: 'end' },
  ];
}
