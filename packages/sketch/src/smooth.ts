// Stage 2: light smoothing with a fixed-window moving average (box filter), applied `passes` times.
import type { Point } from './types.js';

/** Half-window (in resampled points) and passes per smoothing level 0..3. */
export const SMOOTHING_LEVELS: readonly { half: number; passes: number }[] = [
  { half: 0, passes: 0 }, { half: 1, passes: 1 }, { half: 2, passes: 2 }, { half: 3, passes: 3 },
];

/**
 * Moving average of an open polyline. Both ends stay fixed; near an end the window shrinks symmetrically (so the average is
 * not pulled towards the inside of the stroke).
 */
export function smoothOpen(points: readonly Point[], half: number, passes: number): Point[] {
  let current = points.map(p => ({ ...p }));
  const n = current.length;
  if (half <= 0 || n < 3) return current;
  for (let pass = 0; pass < passes; pass++) {
    const next: Point[] = new Array<Point>(n);
    next[0] = current[0]!;
    next[n - 1] = current[n - 1]!;
    for (let i = 1; i < n - 1; i++) {
      const h = Math.min(half, i, n - 1 - i);
      let sx = 0; let sy = 0;
      for (let j = i - h; j <= i + h; j++) { sx += current[j]!.x; sy += current[j]!.y; }
      const count = 2 * h + 1;
      next[i] = { x: sx / count, y: sy / count };
    }
    current = next;
  }
  return current;
}

/** Moving average of a closed polyline (the window wraps around). */
export function smoothClosed(points: readonly Point[], half: number, passes: number): Point[] {
  let current = points.map(p => ({ ...p }));
  const n = current.length;
  if (half <= 0 || n < 2 * half + 2) return current;
  for (let pass = 0; pass < passes; pass++) {
    const next: Point[] = new Array<Point>(n);
    for (let i = 0; i < n; i++) {
      let sx = 0; let sy = 0;
      for (let j = i - half; j <= i + half; j++) { const p = current[(j + n) % n]!; sx += p.x; sy += p.y; }
      next[i] = { x: sx / (2 * half + 1), y: sy / (2 * half + 1) };
    }
    current = next;
  }
  return current;
}
