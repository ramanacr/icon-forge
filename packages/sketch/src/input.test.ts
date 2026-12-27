import { describe, expect, it } from 'vitest';
import { dedupe, MAX_RESAMPLED_POINTS, orderSamples, resample } from './input.js';
import { dist } from './vec.js';

describe('input cleaning and resampling', () => {
  it('orders samples by time, keeps input order on ties, and drops non-finite coordinates', () => {
    const out = orderSamples([{ x: 3, y: 0, t: 30 }, { x: 1, y: 0, t: 10 }, { x: Number.NaN, y: 0, t: 5 }, { x: 2, y: 0, t: 10 }, { x: 4, y: Infinity, t: 1 }]);
    expect(out).toEqual([{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }]);
  });

  it('keeps input order when a timestamp is missing or not finite', () => {
    expect(orderSamples([{ x: 2, y: 0, t: Number.NaN }, { x: 1, y: 0, t: 0 }])).toEqual([{ x: 2, y: 0 }, { x: 1, y: 0 }]);
  });

  it('removes consecutive near-duplicates but ends where the stroke ended', () => {
    const out = dedupe([{ x: 0, y: 0 }, { x: 0.001, y: 0 }, { x: 1, y: 0 }, { x: 1.001, y: 0 }], 0.01);
    expect(out).toEqual([{ x: 0, y: 0 }, { x: 1.001, y: 0 }]);
  });

  it('resamples at an even spacing and keeps both ends exactly', () => {
    const points = [{ x: 0, y: 0 }, { x: 3.3, y: 0 }, { x: 3.3, y: 2.1 }];
    const out = resample(points, 0.2);
    expect(out[0]).toEqual({ x: 0, y: 0 });
    expect(out[out.length - 1]).toEqual({ x: 3.3, y: 2.1 });
    for (let i = 1; i < out.length - 1; i++) expect(dist(out[i - 1]!, out[i]!)).toBeLessThanOrEqual(0.2 + 1e-9);
    // Interior spacing along the path is exact; across the corner the chord is shorter.
    expect(dist(out[1]!, out[2]!)).toBeCloseTo(0.2, 9);
    expect(out.length).toBeGreaterThan(25);
  });

  it('widens the spacing of very long strokes to the point cap', () => {
    const out = resample([{ x: 0, y: 0 }, { x: 10000, y: 0 }], 0.2);
    expect(out.length).toBeLessThanOrEqual(MAX_RESAMPLED_POINTS + 1);
  });

  it('returns a single point for a stroke of zero length', () => {
    expect(resample([{ x: 1, y: 1 }, { x: 1, y: 1 }], 0.2)).toEqual([{ x: 1, y: 1 }]);
  });
});
