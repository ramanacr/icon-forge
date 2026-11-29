import { quantize, type PathDataV1, type SubpathV1 } from '@iconforge/project-model';
import type { BooleanOp, FillRule, GeometryDiagnostic } from '@iconforge/geometry';

/**
 * S-02 Boolean conformance corpus (testing/FIXTURE_CORPUS.md, Geometry section).
 * Fixtures are plain data so the same corpus runs in Node (vitest) and in a browser worker (Playwright raster gate).
 */
type Point = [number, number];
export type Matrix = [number, number, number, number, number, number];

export interface BooleanFixture {
  name: string;
  /** Corpus family from FIXTURE_CORPUS.md. */
  family: string;
  left: PathDataV1;
  right: PathDataV1;
  leftFillRule?: FillRule;
  rightFillRule?: FillRule;
  /** Untransformed sources plus matrices; the raster reference renders these with Canvas transforms. */
  leftSource?: { path: PathDataV1; matrix: Matrix };
  rightSource?: { path: PathDataV1; matrix: Matrix };
  /** Absent: every operation must succeed and meet raster IoU >= 0.999. Present: every operation must return this code. */
  expectDiagnostic?: GeometryDiagnostic['code'];
}

export const OPERATIONS: BooleanOp[] = ['union', 'subtract', 'intersect', 'exclude'];

const q = (point: Point): Point => [quantize(point[0]), quantize(point[1])];
const KAPPA = 0.5522847498307936;

export function polygon(points: Point[]): SubpathV1 {
  return { start: q(points[0]!), segments: points.slice(1).map(to => ({ k: 'L' as const, to: q(to) })), closed: true };
}

export function rect(x: number, y: number, w: number, h: number, reverse = false): SubpathV1 {
  const points: Point[] = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  return polygon(reverse ? points.reverse() : points);
}

/** Four-cubic ellipse; `phase` rotates the starting point by quarter turns to vary parametrization. */
export function ellipse(cx: number, cy: number, rx: number, ry = rx, reverse = false, phase = 0): SubpathV1 {
  const kx = rx * KAPPA; const ky = ry * KAPPA;
  const quarters: Array<{ c1: Point; c2: Point; to: Point }> = [
    { c1: [cx + rx, cy + ky], c2: [cx + kx, cy + ry], to: [cx, cy + ry] },
    { c1: [cx - kx, cy + ry], c2: [cx - rx, cy + ky], to: [cx - rx, cy] },
    { c1: [cx - rx, cy - ky], c2: [cx - kx, cy - ry], to: [cx, cy - ry] },
    { c1: [cx + kx, cy - ry], c2: [cx + rx, cy - ky], to: [cx + rx, cy] },
  ];
  const ordered = [...quarters.slice(phase % 4), ...quarters.slice(0, phase % 4)];
  let start: Point = phase % 4 === 0 ? [cx + rx, cy] : quarters[(phase % 4) - 1]!.to;
  let segments = ordered.map(({ c1, c2, to }) => ({ k: 'C' as const, c1: q(c1), c2: q(c2), to: q(to) }));
  if (reverse) {
    const points = [start, ...ordered.map(segment => segment.to)];
    segments = ordered.map((segment, index) => ({ k: 'C' as const, c1: q(segment.c2), c2: q(segment.c1), to: q(points[index]!) })).reverse();
    start = points[points.length - 1]!;
  }
  return { start: q(start), segments, closed: true };
}

export function transformPath(path: PathDataV1, [a, b, c, d, e, f]: Matrix): PathDataV1 {
  const t = ([x, y]: Point): Point => q([a * x + c * y + e, b * x + d * y + f]);
  return path.map(subpath => ({
    start: t(subpath.start), closed: subpath.closed,
    segments: subpath.segments.map(segment => segment.k === 'L' ? { k: 'L' as const, to: t(segment.to) }
      : segment.k === 'Q' ? { k: 'Q' as const, c: t(segment.c), to: t(segment.to) }
        : { k: 'C' as const, c1: t(segment.c1), c2: t(segment.c2), to: t(segment.to) }),
  }));
}

function star(cx: number, cy: number, r: number): SubpathV1 {
  const points: Point[] = [];
  for (let index = 0; index < 5; index++) {
    const angle = -Math.PI / 2 + index * 4 * Math.PI / 5;
    points.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle)]);
  }
  return polygon(points);
}

function sawtoothRect(x: number, y: number, w: number, h: number, step: number, amplitude: number): SubpathV1 {
  const points: Point[] = [[x, y]];
  for (let offset = step, up = true; offset < w; offset += step, up = !up) points.push([x + offset, y + (up ? -amplitude : 0)]);
  points.push([x + w, y], [x + w, y + h], [x, y + h]);
  return polygon(points);
}

function tinyCurveCircle(cx: number, cy: number, r: number): SubpathV1 {
  const base = ellipse(cx, cy, r);
  // Insert a 0.002-unit cubic and a 0.001-unit line at the start of each quarter.
  const segments: SubpathV1['segments'] = [];
  let previous = base.start;
  for (const segment of base.segments) {
    if (segment.k !== 'C') continue;
    const nudge: Point = q([previous[0] + 0.001, previous[1] + 0.001]);
    segments.push({ k: 'L', to: nudge });
    segments.push({ k: 'C', c1: segment.c1, c2: segment.c2, to: segment.to });
    previous = segment.to;
  }
  return { start: base.start, segments, closed: true };
}

const rotate = (degrees: number, cx: number, cy: number, sx = 1, sy = 1, skew = 0): Matrix => {
  const r = degrees * Math.PI / 180; const k = Math.tan(skew * Math.PI / 180);
  const a = Math.cos(r) * sx; const b = Math.sin(r) * sx;
  const c = (Math.cos(r) * k - Math.sin(r)) * sy; const d = (Math.sin(r) * k + Math.cos(r)) * sy;
  return [a, b, c, d, cx, cy];
};

export function booleanCorpus(): BooleanFixture[] {
  const fixtures: BooleanFixture[] = [
    { name: 'rect-circle-overlap', family: 'rect-circle-overlap', left: [ellipse(10, 10, 10)], right: [rect(10, 5, 15, 10)] },
    { name: 'circle-circle-overlap', family: 'rect-circle-overlap', left: [ellipse(10, 10, 8)], right: [ellipse(18, 12, 7)] },
    { name: 'shallow-circle-crossing', family: 'rect-circle-overlap', left: [ellipse(10, 10, 10)], right: [ellipse(29.8, 10, 10)] },
    { name: 'nested-holes', family: 'nested-holes', left: [rect(0, 0, 20, 20), rect(5, 5, 10, 10, true)], right: [rect(10, 0, 15, 20)] },
    { name: 'donut-vs-rect', family: 'nested-holes', left: [ellipse(12, 12, 10), ellipse(12, 12, 5, 5, true)], right: [rect(12, 0, 14, 24)] },
    { name: 'hole-in-hole', family: 'nested-holes',
      left: [rect(0, 0, 24, 24), rect(3, 3, 18, 18, true), rect(6, 6, 12, 12), rect(9, 9, 6, 6, true)], right: [ellipse(12, 12, 8)] },
    { name: 'touching-edges', family: 'touching-edges', left: [rect(0, 0, 10, 10)], right: [rect(10, 0, 10, 10)] },
    { name: 'touching-vertex', family: 'touching-edges', left: [rect(0, 0, 10, 10)], right: [rect(10, 10, 10, 10)] },
    { name: 'tangent-circles-external', family: 'touching-edges', left: [ellipse(10, 10, 5)], right: [ellipse(20, 10, 5)] },
    { name: 'tangent-circles-internal', family: 'touching-edges', left: [ellipse(10, 10, 10)], right: [ellipse(15, 10, 5)] },
    { name: 'circle-touching-rect', family: 'touching-edges', left: [ellipse(10, 10, 10)], right: [rect(20, 0, 10, 20)] },
    { name: 'coincident-rects', family: 'coincident-edges', left: [rect(0, 0, 10, 10)], right: [rect(0, 0, 10, 10)] },
    { name: 'coincident-rects-reversed', family: 'coincident-edges', left: [rect(0, 0, 10, 10)], right: [rect(0, 0, 10, 10, true)] },
    { name: 'partial-collinear-edges', family: 'coincident-edges', left: [rect(0, 0, 10, 10)], right: [rect(5, 0, 10, 6)] },
    { name: 'coincident-circles-phase', family: 'coincident-edges', left: [ellipse(10, 10, 8)], right: [ellipse(10, 10, 8, 8, false, 1)] },
    { name: 'circle-sharing-rect-edge', family: 'coincident-edges', left: [rect(0, 0, 20, 10)], right: [ellipse(10, 10, 6)] },
    { name: 'compound-bridge', family: 'compound-path', left: [rect(0, 0, 8, 10), rect(12, 0, 8, 10)], right: [rect(4, 3, 12, 4)] },
    { name: 'compound-both-sides', family: 'compound-path',
      left: [ellipse(5, 5, 4), ellipse(15, 5, 4), rect(0, 12, 20, 4)], right: [rect(3, 0, 4, 20), ellipse(15, 14, 3)] },
    { name: 'bowtie-nonzero', family: 'self-intersection', left: [polygon([[0, 0], [20, 20], [20, 0], [0, 20]])], right: [rect(5, 5, 10, 10)] },
    { name: 'figure-eight-curve', family: 'self-intersection',
      left: [{ start: [0, 10], closed: true, segments: [
        { k: 'C', c1: [0, -5], c2: [20, 25], to: [20, 10] }, { k: 'C', c1: [20, -5], c2: [0, 25], to: [0, 10] }] }],
      right: [rect(5, 0, 10, 20)] },
    { name: 'star-nonzero', family: 'evenodd-vs-nonzero', left: [star(12, 12, 11)], right: [ellipse(12, 12, 6)] },
    { name: 'star-evenodd', family: 'evenodd-vs-nonzero', left: [star(12, 12, 11)], leftFillRule: 'evenodd', right: [ellipse(12, 12, 6)] },
    { name: 'same-direction-overlap-nonzero', family: 'evenodd-vs-nonzero',
      left: [rect(0, 0, 14, 14), rect(6, 6, 14, 14)], right: [rect(4, 4, 12, 12)] },
    { name: 'same-direction-overlap-evenodd', family: 'evenodd-vs-nonzero',
      left: [rect(0, 0, 14, 14), rect(6, 6, 14, 14)], leftFillRule: 'evenodd', right: [ellipse(10, 10, 6)], rightFillRule: 'evenodd' },
    { name: 'evenodd-concentric-rings', family: 'evenodd-vs-nonzero',
      left: [ellipse(12, 12, 11), ellipse(12, 12, 7), ellipse(12, 12, 3)], leftFillRule: 'evenodd', right: [rect(12, 0, 12, 24)] },
    { name: 'sawtooth-tiny-segments', family: 'tiny-segments', left: [sawtoothRect(0, 2, 20, 10, 0.05, 0.002)], right: [ellipse(10, 6, 5)] },
    { name: 'tiny-curve-and-line-segments', family: 'tiny-segments', left: [tinyCurveCircle(10, 10, 8)], right: [rect(10, 0, 12, 20)] },
    { name: 'thin-overlap', family: 'tiny-segments', left: [rect(0, 0, 10, 10)], right: [rect(9.9, 0, 10, 10)] },
    { name: 'sliver-overlap-representable', family: 'tiny-segments', left: [rect(0, 0, 1, 1)], right: [rect(0.999, 0, 1, 1)] },
    { name: 'large-coordinates-offset', family: 'large-coordinates', left: [ellipse(50010, 50010, 10)], right: [rect(50010, 50005, 15, 10)] },
    { name: 'large-coordinates-span', family: 'large-coordinates',
      left: [ellipse(10000, 10000, 9000), ellipse(10000, 10000, 4000, 4000, true)], right: [rect(10000, 0, 12000, 20000)] },
    { name: 'large-coordinates-fine-detail', family: 'large-coordinates', left: [rect(99990, 99990, 20, 20)], right: [rect(99999.5, 99990, 0.25, 20)] },
  ];
  const ring = [ellipse(0, 0, 8, 4), ellipse(0, 0, 4, 2, true)];
  const bar: PathDataV1 = [rect(-2, -10, 4, 20)];
  const ringMatrix = rotate(30, 12, 12, 1.2, 1);
  const barMatrix = rotate(-15, 12, 12, 1, 1, 20);
  fixtures.push({ name: 'transformed-ring-vs-skewed-bar', family: 'transformed-groups',
    left: transformPath(ring, ringMatrix), right: transformPath(bar, barMatrix),
    leftSource: { path: ring, matrix: ringMatrix }, rightSource: { path: bar, matrix: barMatrix } });
  const mirror: Matrix = [-1, 0, 0, 1, 20, 0];
  const quarter: PathDataV1 = [polygon([[0, 0], [12, 0], [12, 4], [4, 4], [4, 12], [0, 12]])];
  fixtures.push({ name: 'transformed-mirrored-group', family: 'transformed-groups',
    left: transformPath(quarter, mirror), right: [ellipse(10, 6, 5)], leftSource: { path: quarter, matrix: mirror } });
  // Diagnosed cases: every operation must fail with a stable code and never return geometry.
  const open = { ...rect(0, 0, 10, 10), closed: false };
  fixtures.push(
    { name: 'open-path-rejected', family: 'open-path-rejected', left: [open], right: [rect(5, 0, 10, 10)], expectDiagnostic: 'boolean.invalid-input' },
    { name: 'open-path-rejected-right', family: 'open-path-rejected', left: [rect(0, 0, 10, 10)], right: [rect(5, 5, 4, 4), { ...ellipse(5, 5, 3), closed: false }], expectDiagnostic: 'boolean.invalid-input' },
    { name: 'empty-operand-rejected', family: 'open-path-rejected', left: [], right: [rect(0, 0, 10, 10)], expectDiagnostic: 'boolean.invalid-input' },
    { name: 'empty-subpath-rejected', family: 'open-path-rejected', left: [{ start: [1, 1], segments: [], closed: true }], right: [rect(0, 0, 10, 10)], expectDiagnostic: 'boolean.invalid-input' },
    { name: 'non-finite-rejected', family: 'open-path-rejected', left: [{ start: [0, 0], segments: [{ k: 'L', to: [Number.NaN, 0] }, { k: 'L', to: [10, 10] }], closed: true }], right: [rect(0, 0, 10, 10)], expectDiagnostic: 'boolean.invalid-input' },
  );
  return fixtures;
}

/** Fixtures whose intersection collapses below the coordinate quantum; only `intersect` is diagnosed. */
export const COLLAPSED_INTERSECTION: BooleanFixture = { name: 'sliver-overlap-collapsed', family: 'tiny-segments',
  left: [rect(0, 0, 1, 1)], right: [{ start: [0.9999, 0], segments: [{ k: 'L', to: [1.9999, 0] }, { k: 'L', to: [1.9999, 1] }, { k: 'L', to: [0.9999, 1] }], closed: true }],
  expectDiagnostic: 'boolean.unsupported-geometry' };
