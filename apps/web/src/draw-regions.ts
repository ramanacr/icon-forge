// The shape builder's geometry (ADR-037, D4): the atomic regions of a few overlapping closed shapes, and the shapes that result from
// merging or removing some of them. Pure; the Booleans are the product's own engine (ADR-015), so this runs in the Boolean worker.
import type { BooleanOp, FillRule, IGeometryEngine } from '@iconforge/geometry';
import type { PathDataV1, SubpathV1 } from '@iconforge/project-model';

export interface RegionShape { id: string; path: PathDataV1; fillRule: FillRule }
/** One region: a connected piece covered by exactly the shapes in `members` (indices into the shape list). */
export interface Region { path: PathDataV1; members: number[] }
export type RegionMode = 'merge' | 'remove';
/** `merged` is the new shape made of the touched regions (merge only); `remainders` is what is left of the other shapes touched. */
export interface RegionChange { affected: string[]; merged: PathDataV1 | null; remainders: { id: string; path: PathDataV1 }[] }

/** More shapes than this make too many regions to compute and to aim at (2^6 = 64). */
export const MAX_REGION_SHAPES = 6;
/** Contours smaller than this (in square units) are slivers left by rounding to 0.001. */
const SLIVER = 0.02;

type Point = [number, number];

/** A contour as a polygon, for containment and area; curves are sampled. */
export function flatten(subpath: SubpathV1): Point[] {
  const out: Point[] = [subpath.start];
  let [x, y] = subpath.start;
  for (const segment of subpath.segments) {
    const [tx, ty] = segment.to;
    if (segment.k !== 'L') {
      const [ax, ay] = segment.k === 'Q' ? [x + (segment.c[0] - x) * 2 / 3, y + (segment.c[1] - y) * 2 / 3] : segment.c1;
      const [bx, by] = segment.k === 'Q' ? [tx + (segment.c[0] - tx) * 2 / 3, ty + (segment.c[1] - ty) * 2 / 3] : segment.c2;
      for (let step = 1; step < 12; step++) {
        const s = step / 12; const r = 1 - s;
        out.push([r * r * r * x + 3 * r * r * s * ax + 3 * r * s * s * bx + s * s * s * tx,
          r * r * r * y + 3 * r * r * s * ay + 3 * r * s * s * by + s * s * s * ty]);
      }
    }
    out.push([tx, ty]);
    x = tx; y = ty;
  }
  return out;
}

function area(points: readonly Point[]): number {
  let twice = 0;
  points.forEach((point, i) => { const next = points[(i + 1) % points.length]!; twice += point[0] * next[1] - next[0] * point[1]; });
  return Math.abs(twice) / 2;
}

function crossings(point: Point, polygon: readonly Point[]): number {
  let count = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!; const b = polygon[(i + 1) % polygon.length]!;
    if ((a[1] <= point[1]) !== (b[1] <= point[1]) && a[0] + (point[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0]) > point[0]) count++;
  }
  return count;
}

/** Whether a point is inside a path, counting every contour (even-odd: the engine writes holes as contours of their own). */
export function insidePath(point: { x: number; y: number }, path: PathDataV1): boolean {
  return path.reduce((sum, subpath) => sum + crossings([point.x, point.y], flatten(subpath)), 0) % 2 === 1;
}

/** The pieces of a compound path, each an outer contour with its holes. */
export function islands(path: PathDataV1): PathDataV1[] {
  const contours = path.map(subpath => ({ subpath, points: flatten(subpath) })).map(c => ({ ...c, area: area(c.points) }))
    .filter(c => c.area >= SLIVER);
  // Nesting depth by the majority of three boundary points, since one of them may lie on a touching contour.
  const within = (inner: typeof contours[number], outer: typeof contours[number]): boolean => {
    if (inner === outer || inner.area >= outer.area) return false;
    const n = inner.points.length;
    return [0, Math.floor(n / 3), Math.floor(2 * n / 3)].filter(i => crossings(inner.points[i]!, outer.points) % 2 === 1).length >= 2;
  };
  const parents = contours.map(c => contours.filter(other => within(c, other)).sort((a, b) => a.area - b.area));
  return contours.flatMap((outer, i) => parents[i]!.length % 2 ? []
    : [[outer.subpath, ...contours.filter((_, j) => parents[j]!.length % 2 === 1 && parents[j]![0] === outer).map(c => c.subpath)]]);
}

function solid(path: PathDataV1): PathDataV1 {
  return path.filter(subpath => area(flatten(subpath)) >= SLIVER);
}

function boolean(engine: IGeometryEngine, a: PathDataV1, b: PathDataV1, op: BooleanOp, left: FillRule = 'nonzero', right: FillRule = 'nonzero'): PathDataV1 {
  const out = engine.boolean(a, b, op, { leftFillRule: left, rightFillRule: right });
  if (!out.path) throw new TypeError(out.diagnostics[0]?.code ?? 'boolean.unsupported-geometry');
  return solid(out.path);
}

/** Every region the shapes make, each connected piece on its own. */
export function findRegions(shapes: readonly RegionShape[], engine: IGeometryEngine): Region[] {
  if (shapes.length > MAX_REGION_SHAPES) throw new TypeError('draw.too-many-shapes');
  let regions: Region[] = [];
  let covered: PathDataV1 = [];
  shapes.forEach((shape, index) => {
    const next: Region[] = [];
    for (const region of regions) {
      const inside = boolean(engine, region.path, shape.path, 'intersect', 'nonzero', shape.fillRule);
      const outside = boolean(engine, region.path, shape.path, 'subtract', 'nonzero', shape.fillRule);
      if (inside.length) next.push({ path: inside, members: [...region.members, index] });
      if (outside.length) next.push({ path: outside, members: region.members });
    }
    const own = covered.length ? boolean(engine, shape.path, covered, 'subtract', shape.fillRule) : shape.path;
    if (own.length) next.push({ path: own, members: [index] });
    covered = covered.length ? boolean(engine, covered, shape.path, 'union', 'nonzero', shape.fillRule) : shape.path;
    regions = next;
  });
  return regions.flatMap(region => islands(region.path).map(path => ({ path, members: region.members })));
}

/** What merging or removing the touched regions does to the shapes. Null when nothing would change. */
export function changeRegions(shapes: readonly RegionShape[], regions: readonly Region[], touched: readonly number[], mode: RegionMode,
  engine: IGeometryEngine): RegionChange | null {
  const picked = regions.filter((_, i) => touched.includes(i));
  const affected = shapes.map((_, i) => i).filter(i => picked.some(region => region.members.includes(i)));
  if (!affected.length) return null;
  // A shape whose every region was touched goes in whole, which keeps its curves exactly.
  const whole = affected.filter(i => regions.every((region, j) => !region.members.includes(i) || touched.includes(j)));
  if (mode === 'merge' && affected.length === 1 && whole.length === 1) return null;
  const pieces = [...whole.map(i => ({ path: shapes[i]!.path, fillRule: shapes[i]!.fillRule })),
    ...picked.filter(region => !region.members.some(i => whole.includes(i))).map(region => ({ path: region.path, fillRule: 'nonzero' as FillRule }))];
  let cut = pieces[0]!.path;
  let rule = pieces[0]!.fillRule;
  for (const piece of pieces.slice(1)) {
    cut = boolean(engine, cut, piece.path, 'union', rule, piece.fillRule);
    rule = 'nonzero';
  }
  const remainders = affected.filter(i => !whole.includes(i)).flatMap(i => {
    const path = boolean(engine, shapes[i]!.path, cut, 'subtract', shapes[i]!.fillRule, rule);
    return path.length ? [{ id: shapes[i]!.id, path }] : [];
  });
  return { affected: affected.map(i => shapes[i]!.id), merged: mode === 'merge' ? cut : null, remainders };
}
