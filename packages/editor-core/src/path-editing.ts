import { ProjectDispatcher } from '@iconforge/application';
import { applyPathEdits, type PathSegmentEditV1, type ProjectCommand } from '@iconforge/commands';
import { quantize, type PathDataV1, type SceneNodeV1, type SegmentV1, type UUID } from '@iconforge/project-model';

type Point = [number, number];
/** A node (anchor) or one of its Bézier handles. Anchor 0 is `start`; anchor i > 0 is `segments[i - 1].to`. */
export interface PathPointRef { subpath: number; anchor: number; part: 'anchor' | 'in' | 'out' }
export interface PathAnchorView { subpath: number; anchor: number; at: Point; in?: Point; out?: Point }

const q = (value: number): number => quantize(value);
const qp = (point: Point): Point => [q(point[0]), q(point[1])];
const add = (point: Point, dx: number, dy: number): Point => qp([point[0] + dx, point[1] + dy]);
const lerp = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

function subpathAt(path: PathDataV1, index: number) {
  const subpath = path[index];
  if (!subpath) throw new TypeError('path.point.not-found');
  return subpath;
}

function anchorPoint(path: PathDataV1, subpath: number, anchor: number): Point {
  const entry = subpathAt(path, subpath);
  const point = anchor === 0 ? entry.start : entry.segments[anchor - 1]?.to;
  if (!point) throw new TypeError('path.point.not-found');
  return point;
}

/** Anchors with the handles that belong to them, in path order (for handles on canvas and the Paths list). */
export function pathAnchors(path: PathDataV1): PathAnchorView[] {
  return path.flatMap((subpath, s) => [subpath.start, ...subpath.segments.map(segment => segment.to)].map((at, anchor) => {
    const before = subpath.segments[anchor - 1];
    const after = subpath.segments[anchor];
    const view: PathAnchorView = { subpath: s, anchor, at: [...at] };
    if (before?.k === 'C') view.in = [...before.c2];
    else if (before?.k === 'Q') view.in = [...before.c];
    if (after?.k === 'C') view.out = [...after.c1];
    else if (after?.k === 'Q') view.out = [...after.c];
    return view;
  }));
}

export function pathPoint(path: PathDataV1, ref: PathPointRef): Point {
  const view = pathAnchors(path).find(entry => entry.subpath === ref.subpath && entry.anchor === ref.anchor);
  const point = view && (ref.part === 'anchor' ? view.at : view[ref.part]);
  if (!point) throw new TypeError('path.point.not-found');
  return point;
}

/**
 * Moves an anchor (with its own handles) or a single handle by a delta. A quadratic control point is shared by both
 * ends of its segment, so moving an anchor leaves it in place.
 */
export function movePointEdits(path: PathDataV1, ref: PathPointRef, dx: number, dy: number): PathSegmentEditV1[] {
  const subpath = subpathAt(path, ref.subpath);
  pathPoint(path, ref);
  const edits: PathSegmentEditV1[] = [];
  const before = subpath.segments[ref.anchor - 1];
  const after = subpath.segments[ref.anchor];
  if (ref.part === 'anchor') {
    if (ref.anchor === 0) edits.push({ op: 'setStart', subpath: ref.subpath, at: add(subpath.start, dx, dy) });
    if (before) {
      const moved: SegmentV1 = before.k === 'C' ? { ...before, c2: add(before.c2, dx, dy), to: add(before.to, dx, dy) }
        : { ...before, to: add(before.to, dx, dy) };
      edits.push({ op: 'replaceSegment', subpath: ref.subpath, segment: ref.anchor - 1, with: moved });
    }
    if (after?.k === 'C') {
      edits.push({ op: 'replaceSegment', subpath: ref.subpath, segment: ref.anchor, with: { ...after, c1: add(after.c1, dx, dy) } });
    }
  } else {
    const index = ref.part === 'in' ? ref.anchor - 1 : ref.anchor;
    const segment = subpath.segments[index]!;
    const moved: SegmentV1 = segment.k === 'Q' ? { ...segment, c: add(segment.c, dx, dy) }
      : segment.k === 'C' ? (ref.part === 'in' ? { ...segment, c2: add(segment.c2, dx, dy) } : { ...segment, c1: add(segment.c1, dx, dy) })
        : segment;
    edits.push({ op: 'replaceSegment', subpath: ref.subpath, segment: index, with: moved });
  }
  return edits;
}

/** Edits that put a point at an exact position (numeric node fields). */
export function setPointEdits(path: PathDataV1, ref: PathPointRef, at: Point): PathSegmentEditV1[] {
  const current = pathPoint(path, ref);
  return movePointEdits(path, ref, at[0] - current[0], at[1] - current[1]);
}

/** Splits segment `segment` at `t` (de Casteljau), adding one node; the shape is unchanged up to quantization. */
export function insertNodeEdits(path: PathDataV1, subpathIndex: number, segment: number, t = 0.5): PathSegmentEditV1[] {
  const subpath = subpathAt(path, subpathIndex);
  const target = subpath.segments[segment];
  if (!target || !(t > 0 && t < 1)) throw new TypeError('path.segment.not-found');
  const from = anchorPoint(path, subpathIndex, segment);
  let first: SegmentV1;
  let second: SegmentV1;
  if (target.k === 'L') {
    const mid = qp(lerp(from, target.to, t));
    first = { k: 'L', to: mid };
    second = { k: 'L', to: [...target.to] };
  } else if (target.k === 'Q') {
    const a = lerp(from, target.c, t);
    const b = lerp(target.c, target.to, t);
    const mid = qp(lerp(a, b, t));
    first = { k: 'Q', c: qp(a), to: mid };
    second = { k: 'Q', c: qp(b), to: [...target.to] };
  } else {
    const a = lerp(from, target.c1, t);
    const b = lerp(target.c1, target.c2, t);
    const c = lerp(target.c2, target.to, t);
    const ab = lerp(a, b, t);
    const bc = lerp(b, c, t);
    const mid = qp(lerp(ab, bc, t));
    first = { k: 'C', c1: qp(a), c2: qp(ab), to: mid };
    second = { k: 'C', c1: qp(bc), c2: qp(c), to: [...target.to] };
  }
  return [{ op: 'replaceSegment', subpath: subpathIndex, segment, with: first },
    { op: 'insertSegment', subpath: subpathIndex, index: segment + 1, segment: second }];
}

/** Removes a node; neighbouring segments merge (keeping the outer handles). A subpath keeps at least two nodes. */
export function deleteNodeEdits(path: PathDataV1, subpathIndex: number, anchor: number): PathSegmentEditV1[] {
  const subpath = subpathAt(path, subpathIndex);
  anchorPoint(path, subpathIndex, anchor);
  if (subpath.segments.length < 2) throw new TypeError('path.node.minimum');
  if (anchor === 0) {
    return [{ op: 'setStart', subpath: subpathIndex, at: [...subpath.segments[0]!.to] },
      { op: 'removeSegment', subpath: subpathIndex, segment: 0 }];
  }
  if (anchor === subpath.segments.length) return [{ op: 'removeSegment', subpath: subpathIndex, segment: anchor - 1 }];
  const before = subpath.segments[anchor - 1]!;
  const after = subpath.segments[anchor]!;
  const out = before.k === 'C' ? before.c1 : before.k === 'Q' ? before.c : null;
  const into = after.k === 'C' ? after.c2 : after.k === 'Q' ? after.c : null;
  const merged: SegmentV1 = !out && !into ? { k: 'L', to: [...after.to] }
    : { k: 'C', c1: [...(out ?? anchorPoint(path, subpathIndex, anchor - 1))], c2: [...(into ?? after.to)], to: [...after.to] };
  return [{ op: 'replaceSegment', subpath: subpathIndex, segment: anchor - 1, with: merged },
    { op: 'removeSegment', subpath: subpathIndex, segment: anchor }];
}

/** Converts a segment between line, quadratic and cubic with geometry-preserving defaults where exact. */
export function convertSegmentEdits(path: PathDataV1, subpathIndex: number, segment: number,
  kind: SegmentV1['k']): PathSegmentEditV1[] {
  const subpath = subpathAt(path, subpathIndex);
  const target = subpath.segments[segment];
  if (!target) throw new TypeError('path.segment.not-found');
  if (target.k === kind) return [];
  const from = anchorPoint(path, subpathIndex, segment);
  const to = target.to;
  let next: SegmentV1;
  if (kind === 'L') next = { k: 'L', to: [...to] };
  else if (kind === 'Q') {
    const c = target.k === 'C'
      ? [(3 * (target.c1[0] + target.c2[0]) - from[0] - to[0]) / 4, (3 * (target.c1[1] + target.c2[1]) - from[1] - to[1]) / 4] as Point
      : lerp(from, to, 0.5);
    next = { k: 'Q', c: qp(c), to: [...to] };
  } else {
    // Line → cubic at thirds; quadratic → cubic by exact degree elevation.
    const control = target.k === 'Q' ? target.c : null;
    next = control
      ? { k: 'C', c1: qp(lerp(from, control, 2 / 3)), c2: qp(lerp(to, control, 2 / 3)), to: [...to] }
      : { k: 'C', c1: qp(lerp(from, to, 1 / 3)), c2: qp(lerp(from, to, 2 / 3)), to: [...to] };
  }
  return [{ op: 'replaceSegment', subpath: subpathIndex, segment, with: next }];
}

export function setClosedEdits(path: PathDataV1, subpathIndex: number, closed: boolean): PathSegmentEditV1[] {
  return subpathAt(path, subpathIndex).closed === closed ? [] : [{ op: 'setClosed', subpath: subpathIndex, closed }];
}

type EditCommand = Extract<ProjectCommand, { type: 'path.editSegments' }>;
export type PathEditGestureRequest = Pick<EditCommand, 'commandVersion' | 'commandId' | 'projectId' | 'issuedAt' | 'actor'> & {
  iconId: UUID; nodeId: UUID;
};
export interface PathEditPreview { iconId: UUID; nodeId: UUID; path: PathDataV1; revision: number }

/**
 * Ephemeral node/handle drag. Each frame recomputes edits from the gesture's base path, so the preview never enters
 * the journal; `commit` dispatches exactly one `path.editSegments` (one undo unit) or nothing.
 */
export class PathEditGesture {
  private edits: PathSegmentEditV1[] = [];
  private path: PathDataV1;
  private active = true;
  private readonly revision: number;
  readonly basePath: PathDataV1;

  constructor(private readonly dispatcher: ProjectDispatcher, private readonly request: PathEditGestureRequest) {
    const project = dispatcher.project;
    const icon = project?.icons.find(candidate => candidate.id === request.iconId);
    const node = icon && findNode(icon.nodes, request.nodeId);
    if (!node || node.type !== 'path') throw new TypeError('path.editSegments.not-a-path');
    if (node.locked) throw new TypeError('path.editSegments.locked');
    this.revision = dispatcher.revision;
    this.basePath = structuredClone(node.path);
    this.path = structuredClone(node.path);
  }

  get preview(): PathEditPreview {
    return { iconId: this.request.iconId, nodeId: this.request.nodeId, path: structuredClone(this.path), revision: this.revision };
  }

  update(edits: PathSegmentEditV1[]): PathEditPreview {
    if (!this.active) throw new TypeError('gesture.finished');
    this.path = edits.length ? applyPathEdits(this.basePath, edits) : structuredClone(this.basePath);
    this.edits = structuredClone(edits);
    return this.preview;
  }

  cancel(): void {
    if (!this.active) throw new TypeError('gesture.finished');
    this.active = false;
  }

  commit(): ReturnType<ProjectDispatcher['dispatch']> | null {
    if (!this.active) throw new TypeError('gesture.finished');
    this.active = false;
    if (!this.edits.length || JSON.stringify(this.path) === JSON.stringify(this.basePath)) return null;
    const { iconId, nodeId, ...envelope } = this.request;
    return this.dispatcher.dispatch({ ...envelope, expectedRevision: this.revision, type: 'path.editSegments',
      payload: { iconId, nodeId, edits: structuredClone(this.edits) } });
  }
}

function findNode(nodes: SceneNodeV1[], id: UUID): SceneNodeV1 | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.type === 'group') {
      const nested = findNode(node.children, id);
      if (nested) return nested;
    }
  }
  return null;
}
