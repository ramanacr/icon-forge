// Stage 1: clean the raw samples, then resample them at an even spacing along the stroke.
import type { Point, SketchSample } from './types.js';
import { dist } from './vec.js';

/** Hard cap on resampled points; long strokes get a wider spacing instead (keeps fitting time bounded). */
export const MAX_RESAMPLED_POINTS = 1200;

/**
 * Drop samples with a non-finite coordinate and order the rest by time. Ties (and a stroke whose timestamps are not all finite)
 * keep the input order, so the result does not depend on the sort implementation.
 */
export function orderSamples(samples: readonly SketchSample[]): Point[] {
  const valid: { x: number; y: number; t: number; i: number }[] = [];
  let timed = true;
  samples.forEach((s, i) => {
    if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.y)) return;
    if (!Number.isFinite(s.t)) timed = false;
    valid.push({ x: s.x, y: s.y, t: s.t, i });
  });
  if (timed) valid.sort((a, b) => (a.t - b.t) || (a.i - b.i));
  return valid.map(s => ({ x: s.x, y: s.y }));
}

/** Remove consecutive points closer than `epsilon`. The last point is kept (moved onto) so the stroke ends where it ended. */
export function dedupe(points: readonly Point[], epsilon: number): Point[] {
  if (points.length === 0) return [];
  const out: Point[] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const p = points[i]!;
    if (dist(p, out[out.length - 1]!) >= epsilon) out.push(p);
    else if (i === points.length - 1 && out.length > 1) out[out.length - 1] = p;
  }
  return out;
}

/**
 * Resample a polyline at an even arc-length `spacing` (widened when the stroke would need more than MAX_RESAMPLED_POINTS). The
 * first and last points are kept exactly; the last interval may be shorter.
 */
export function resample(points: readonly Point[], spacing: number): Point[] {
  if (points.length < 2) return points.map(p => ({ ...p }));
  let total = 0;
  for (let i = 1; i < points.length; i++) total += dist(points[i - 1]!, points[i]!);
  if (total <= 0) return [{ ...points[0]! }];
  const step = Math.max(spacing, total / (MAX_RESAMPLED_POINTS - 1));
  const out: Point[] = [{ ...points[0]! }];
  let carried = 0; // distance travelled since the last emitted point
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const segment = dist(a, b);
    if (segment <= 0) continue;
    let along = step - carried; // distance into this segment of the next emitted point
    while (along <= segment) {
      const t = along / segment;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      along += step;
    }
    carried = segment - (along - step);
  }
  const last = points[points.length - 1]!;
  const tail = out[out.length - 1]!;
  // Replace a final point that sits almost on the end, else append the end.
  if (dist(tail, last) < step * 0.35 && out.length > 1) out[out.length - 1] = { ...last };
  else if (dist(tail, last) > 0) out.push({ ...last });
  return out;
}
