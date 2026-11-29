import type { BooleanOptions, FillRule, IGeometryEngine } from '@iconforge/geometry';
import { quantize, type MatrixV1, type PathDataV1, type SceneNodeV1, type SubpathV1 } from '@iconforge/project-model';

/** A clip region in some node's content coordinates. */
export interface ClipRegion { path: PathDataV1; fillRule: FillRule }

type Point = [number, number];

const KAPPA = 0.5522847498307936;

export function invert([a, b, c, d, e, f]: MatrixV1): MatrixV1 {
  const determinant = a * d - b * c;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) throw new TypeError('import.clip-unsupported');
  return [d / determinant, -b / determinant, -c / determinant, a / determinant,
    (c * f - d * e) / determinant, (b * e - a * f) / determinant];
}

export function transformPath(path: PathDataV1, [a, b, c, d, e, f]: MatrixV1): PathDataV1 {
  const map = ([x, y]: Point): Point => [quantize(a * x + c * y + e), quantize(b * x + d * y + f)];
  return path.map(subpath => ({ start: map(subpath.start), closed: subpath.closed, segments: subpath.segments.map(segment =>
    segment.k === 'L' ? { k: 'L' as const, to: map(segment.to) }
      : segment.k === 'Q' ? { k: 'Q' as const, c: map(segment.c), to: map(segment.to) }
        : { k: 'C' as const, c1: map(segment.c1), c2: map(segment.c2), to: map(segment.to) }) }));
}

function ellipsePath(cx: number, cy: number, rx: number, ry: number): SubpathV1 {
  const q = (value: number): number => quantize(value);
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  return { start: [q(cx + rx), q(cy)], closed: true, segments: [
    { k: 'C', c1: [q(cx + rx), q(cy + ky)], c2: [q(cx + kx), q(cy + ry)], to: [q(cx), q(cy + ry)] },
    { k: 'C', c1: [q(cx - kx), q(cy + ry)], c2: [q(cx - rx), q(cy + ky)], to: [q(cx - rx), q(cy)] },
    { k: 'C', c1: [q(cx - rx), q(cy - ky)], c2: [q(cx - kx), q(cy - ry)], to: [q(cx), q(cy - ry)] },
    { k: 'C', c1: [q(cx + kx), q(cy - ry)], c2: [q(cx + rx), q(cy - ky)], to: [q(cx + rx), q(cy)] },
  ] };
}

/** Filled outline of a primitive in its own coordinates (open subpaths close implicitly, as SVG fill does). */
export function fillPath(node: SceneNodeV1): { path: PathDataV1; fillRule: FillRule } {
  const q = (value: number): number => quantize(value);
  if (node.type === 'rect') {
    const { x, y, width: w, height: h } = node;
    if (w <= 0 || h <= 0) return { path: [], fillRule: 'nonzero' };
    const rx = Math.min(node.rx, w / 2);
    const ry = Math.min(node.ry, h / 2);
    if (rx <= 0 || ry <= 0) {
      return { fillRule: 'nonzero', path: [{ start: [x, y], closed: true, segments: [
        { k: 'L', to: [q(x + w), y] }, { k: 'L', to: [q(x + w), q(y + h)] }, { k: 'L', to: [x, q(y + h)] }] }] };
    }
    const kx = rx * KAPPA;
    const ky = ry * KAPPA;
    const r = x + w;
    const b = y + h;
    return { fillRule: 'nonzero', path: [{ start: [q(x + rx), y], closed: true, segments: [
      { k: 'L', to: [q(r - rx), y] },
      { k: 'C', c1: [q(r - rx + kx), y], c2: [q(r), q(y + ry - ky)], to: [q(r), q(y + ry)] },
      { k: 'L', to: [q(r), q(b - ry)] },
      { k: 'C', c1: [q(r), q(b - ry + ky)], c2: [q(r - rx + kx), q(b)], to: [q(r - rx), q(b)] },
      { k: 'L', to: [q(x + rx), q(b)] },
      { k: 'C', c1: [q(x + rx - kx), q(b)], c2: [x, q(b - ry + ky)], to: [x, q(b - ry)] },
      { k: 'L', to: [x, q(y + ry)] },
      { k: 'C', c1: [x, q(y + ry - ky)], c2: [q(x + rx - kx), y], to: [q(x + rx), y] },
    ] }] };
  }
  if (node.type === 'ellipse') {
    return { fillRule: 'nonzero', path: node.rx > 0 && node.ry > 0 ? [ellipsePath(node.cx, node.cy, node.rx, node.ry)] : [] };
  }
  if (node.type === 'polyline') {
    const segments: SubpathV1['segments'] = [];
    for (let index = 2; index < node.points.length; index += 2) {
      segments.push({ k: 'L', to: [node.points[index]!, node.points[index + 1]!] });
    }
    return { fillRule: 'nonzero', path: [{ start: [node.points[0]!, node.points[1]!], closed: true, segments }] };
  }
  if (node.type === 'path') {
    return { fillRule: node.fillRule, path: node.path.filter(subpath => subpath.segments.length)
      .map(subpath => ({ ...subpath, closed: true })) };
  }
  throw new TypeError('import.clip-unsupported');
}

export function intersectAll(engine: IGeometryEngine, subject: { path: PathDataV1; fillRule: FillRule },
  clips: readonly ClipRegion[]): PathDataV1 {
  let path = subject.path;
  let fillRule = subject.fillRule;
  for (const clip of clips) {
    if (!path.length || !clip.path.length) return [];
    const options: BooleanOptions = { leftFillRule: fillRule, rightFillRule: clip.fillRule };
    const result = engine.boolean(path, clip.path, 'intersect', options);
    if (!result.path || result.diagnostics.length) throw new TypeError('import.clip-unsupported');
    path = result.path;
    fillRule = 'nonzero';
  }
  return path;
}

export function unionAll(engine: IGeometryEngine, shapes: readonly ClipRegion[]): ClipRegion {
  const present = shapes.filter(shape => shape.path.length);
  if (!present.length) return { path: [], fillRule: 'nonzero' };
  let region = present[0]!;
  for (const shape of present.slice(1)) {
    const result = engine.boolean(region.path, shape.path, 'union', { leftFillRule: region.fillRule, rightFillRule: shape.fillRule });
    if (!result.path || result.diagnostics.length) throw new TypeError('import.clip-unsupported');
    region = { path: result.path, fillRule: 'nonzero' };
  }
  return region;
}
