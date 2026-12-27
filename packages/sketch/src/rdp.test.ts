import { describe, expect, it } from 'vitest';
import { rdp, rdpClosedIndices, rdpIndices } from './rdp.js';
import { segmentDistance } from './vec.js';
import { prng } from './test-recordings.js';

describe('Ramer–Douglas–Peucker', () => {
  it('drops collinear points and keeps the ends', () => {
    expect(rdp([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0.01 }, { x: 3, y: 0 }], 0.1)).toEqual([{ x: 0, y: 0 }, { x: 3, y: 0 }]);
  });

  it('keeps a corner and every dropped point is within the tolerance of the kept polyline', () => {
    const random = prng(7);
    const points = Array.from({ length: 80 }, (_, i) => ({ x: i < 40 ? i * 0.25 : 10, y: (i < 40 ? 0 : (i - 40) * 0.25) + (random() - 0.5) * 0.1 }));
    const kept = rdpIndices(points, 0.2);
    expect(kept.length).toBeLessThan(8);
    for (let k = 1; k < kept.length; k++) {
      for (let i = kept[k - 1]!; i <= kept[k]!; i++) expect(segmentDistance(points[i]!, points[kept[k - 1]!]!, points[kept[k]!]!)).toBeLessThanOrEqual(0.2);
    }
  });

  it('simplifies a closed square to its four corners', () => {
    const ring = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 10, y: 10 }, { x: 5, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 5 }];
    expect(rdpClosedIndices(ring, 0.1)).toEqual([0, 2, 4, 6]);
  });
});
