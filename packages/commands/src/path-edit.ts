import { quantize, type PathDataV1, type SegmentV1 } from '@iconforge/project-model';

type Point = [number, number];

/**
 * Structural edits for `path.editSegments` (SC §7, ADR-019). Indices address the path as it stands after the previous
 * edit. Anchor 0 of a subpath is `start`; anchor i > 0 is `segments[i - 1].to`.
 */
export type PathSegmentEditV1 =
  | { op: 'setStart'; subpath: number; at: Point }
  | { op: 'replaceSegment'; subpath: number; segment: number; with: SegmentV1 }
  | { op: 'insertSegment'; subpath: number; index: number; segment: SegmentV1 }
  | { op: 'removeSegment'; subpath: number; segment: number }
  | { op: 'setClosed'; subpath: number; closed: boolean };

export const PATH_EDIT_LIMIT = 4096;

function point(value: unknown): Point {
  if (!Array.isArray(value) || value.length !== 2
    || value.some(part => typeof part !== 'number' || !Number.isFinite(part) || quantize(part) !== part)) {
    throw new TypeError('path.editSegments.point.invalid');
  }
  return [value[0], value[1]];
}

function segment(value: SegmentV1): SegmentV1 {
  if (value.k === 'L') return { k: 'L', to: point(value.to) };
  if (value.k === 'Q') return { k: 'Q', c: point(value.c), to: point(value.to) };
  if (value.k === 'C') return { k: 'C', c1: point(value.c1), c2: point(value.c2), to: point(value.to) };
  throw new TypeError('path.editSegments.segment.invalid');
}

function index(value: number, length: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value >= length) throw new TypeError('path.editSegments.index.invalid');
  return value;
}

/** Pure: applies edits to a copy. Throws a stable code on any malformed edit; the input is never mutated. */
export function applyPathEdits(path: PathDataV1, edits: readonly PathSegmentEditV1[]): PathDataV1 {
  if (!edits.length) throw new TypeError('path.editSegments.empty');
  if (edits.length > PATH_EDIT_LIMIT) throw new TypeError('path.editSegments.too-many');
  const next = structuredClone(path);
  for (const edit of edits) {
    const subpath = next[index(edit.subpath, next.length)]!;
    if (edit.op === 'setStart') subpath.start = point(edit.at);
    else if (edit.op === 'replaceSegment') {
      subpath.segments[index(edit.segment, subpath.segments.length)] = segment(edit.with);
    } else if (edit.op === 'insertSegment') {
      subpath.segments.splice(index(edit.index, subpath.segments.length + 1), 0, segment(edit.segment));
    } else if (edit.op === 'removeSegment') {
      index(edit.segment, subpath.segments.length);
      if (subpath.segments.length === 1) throw new TypeError('path.editSegments.last-segment');
      subpath.segments.splice(edit.segment, 1);
    } else if (edit.op === 'setClosed') {
      if (typeof edit.closed !== 'boolean') throw new TypeError('path.editSegments.closed.invalid');
      subpath.closed = edit.closed;
    } else throw new TypeError('path.editSegments.op.unsupported');
  }
  return next;
}
