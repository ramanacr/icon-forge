// Pipeline: preprocessing, loops, straight runs, optimal polygon, vertex adjustment, corners and smoothing, curve merging.
import { extractLoops } from './boundary.js';
import { analyseVertices } from './corners.js';
import { autoUpscaleFactor, prepareMask, type BinaryMask } from './mask.js';
import { planPieces } from './merge.js';
import { resolveTraceOptions, type ResolvedTraceOptions } from './options.js';
import { emitOutline } from './outline.js';
import { optimalPolygon } from './polygon.js';
import { refineVertices } from './refine.js';
import { straightReach } from './straightness.js';
import type { RgbaImage, TraceOptions, TraceResult, TraceStats, TracedPath } from './types.js';

/** Trace an RGBA image into closed outlines of lines and cubics. Pure and deterministic: same input, same output. */
export function traceBitmap(image: RgbaImage, options: TraceOptions = {}): TraceResult {
  const settings = resolveTraceOptions(options);
  const factor = settings.upscale === 'auto' ? autoUpscaleFactor(image.width, image.height) : settings.upscale;
  const { mask, level } = prepareMask(image, settings.threshold, settings.invert, factor, settings.resample);
  const { paths, stats } = tracePaths(mask, settings, factor);
  return { width: image.width, height: image.height, threshold: level, upscale: factor, paths, stats };
}

/** Stages 2 to 7 on one binary mask that is `factor` times the source size: loops, polygons, curves. Shared by mono and colour layers. */
export function tracePaths(mask: BinaryMask, settings: ResolvedTraceOptions, factor: number): { paths: TracedPath[]; stats: TraceStats } {
  const loops = extractLoops(mask, settings.ambiguity, settings.minSpeckleArea * factor * factor);
  const paths: TracedPath[] = [];
  let lineCount = 0;
  let cubicCount = 0;
  let holeCount = 0;
  for (const loop of loops) {
    const reach = straightReach(loop.xs, loop.ys);
    const corners = optimalPolygon(loop.xs, loop.ys, reach);
    const refined = refineVertices(loop.xs, loop.ys, corners);
    const shapes = analyseVertices(refined.x, refined.y, settings.cornerThreshold);
    const pieces = planPieces(shapes, settings.mergeCurves, settings.curveTolerance);
    const path = emitOutline(shapes, pieces, loop.hole, loop.area, 1 / factor);
    paths.push(path);
    if (path.hole) holeCount++;
    for (const segment of path.segments) { if (segment.kind === 'line') lineCount++; else cubicCount++; }
    const last = path.segments[path.segments.length - 1];
    if (!last || last.to.x !== path.start.x || last.to.y !== path.start.y) lineCount++; // implied closing edge
  }
  return { paths, stats: { pathCount: paths.length, holeCount, lineCount, cubicCount, nodeCount: lineCount + cubicCount } };
}
