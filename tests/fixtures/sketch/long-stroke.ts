import type { SketchSample } from '../../../packages/sketch/src/index.js';
import { cosPoly, prng, sinPoly } from '../../../packages/sketch/src/test-recordings.js';

/** A long scribble for timing: `count` samples of a wandering spiral-like curve with jitter, inside the 24-unit grid. */
export function longStroke(count: number): SketchSample[] {
  const random = prng(2000);
  const out: SketchSample[] = [];
  for (let i = 0; i < count; i++) {
    const s = i / (count - 1);
    const a = s * 6 * 2 * Math.PI;
    const r = 3 + 6 * s + 1.5 * sinPoly(5 * a);
    out.push({ x: 12 + r * cosPoly(a) + (random() - 0.5) * 0.1, y: 12 + r * sinPoly(a) + (random() - 0.5) * 0.1, t: i * 4 });
  }
  return out;
}
