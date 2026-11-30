import type { BooleanOptions, FillRule, IGeometryEngine } from '@iconforge/geometry';
import type { MatrixV1, PathDataV1 } from '@iconforge/project-model';
import { fillPath, transformPath } from '@iconforge/geometry';
export { fillPath, transformPath };

/** A clip region in some node's content coordinates. */
export interface ClipRegion { path: PathDataV1; fillRule: FillRule }

export function invert([a, b, c, d, e, f]: MatrixV1): MatrixV1 {
  const determinant = a * d - b * c;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) throw new TypeError('import.clip-unsupported');
  return [d / determinant, -b / determinant, -c / determinant, a / determinant,
    (c * f - d * e) / determinant, (b * e - a * f) / determinant];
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
