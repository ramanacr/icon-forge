import { describe, expect, it } from 'vitest';
import { smoothClosed, smoothOpen, SMOOTHING_LEVELS } from './smooth.js';
import { prng } from './test-recordings.js';

describe('moving-average smoothing', () => {
  const random = prng(42);
  const noisy = Array.from({ length: 60 }, (_, i) => ({ x: i * 0.2, y: (random() - 0.5) * 0.4 }));
  const spread = (points: { y: number }[]): number => Math.sqrt(points.reduce((s, p) => s + p.y * p.y, 0) / points.length);

  it('keeps the ends of an open stroke fixed and reduces jitter', () => {
    const out = smoothOpen(noisy, 2, 2);
    expect(out[0]).toEqual(noisy[0]);
    expect(out[out.length - 1]).toEqual(noisy[noisy.length - 1]);
    expect(spread(out.slice(1, -1))).toBeLessThan(spread(noisy.slice(1, -1)) * 0.6);
  });

  it('leaves a straight evenly spaced line unchanged', () => {
    const line = Array.from({ length: 20 }, (_, i) => ({ x: i, y: 2 * i }));
    expect(smoothOpen(line, 3, 3).map(p => [Math.round(p.x * 1e9) / 1e9, Math.round(p.y * 1e9) / 1e9])).toEqual(line.map(p => [p.x, p.y]));
  });

  it('wraps around on a closed stroke and keeps the point count', () => {
    const out = smoothClosed(noisy, 2, 1);
    expect(out).toHaveLength(noisy.length);
    // The first point averages its neighbours on both sides of the seam.
    const expected = [-2, -1, 0, 1, 2].map(o => noisy[(o + noisy.length) % noisy.length]!.x).reduce((a, b) => a + b, 0) / 5;
    expect(out[0]!.x).toBeCloseTo(expected, 12);
  });

  it('level 0 does nothing', () => {
    const { half, passes } = SMOOTHING_LEVELS[0]!;
    expect(smoothOpen(noisy, half, passes)).toEqual(noisy);
  });
});
