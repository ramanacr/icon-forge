import { describe, expect, it } from 'vitest';
import { toSvg, traceBitmap, type RgbaImage, type TraceOptions, type TracedPath } from './index.js';
import { randomMask } from './test-fixtures.js';

function imageFrom(width: number, height: number, inside: (x: number, y: number) => boolean): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (inside(x, y)) data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
  }
  return { width, height, data };
}

const ring = imageFrom(48, 48, (x, y) => {
  const d = (x + 0.5 - 24) * (x + 0.5 - 24) + (y + 0.5 - 24) * (y + 0.5 - 24);
  return d <= 400 && d >= 100;
});
const blobs = (seed: number): RgbaImage => {
  const mask = randomMask(seed, 40, 30, 0.5);
  return imageFrom(40, 30, (x, y) => mask.bits[y * 40 + x] === 1);
};

/** Signed area of the polygon through the on-curve points (positive = clockwise on screen). */
function signedArea(path: TracedPath): number {
  const points = [path.start, ...path.segments.map(segment => segment.to)];
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!; const b = points[(i + 1) % points.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

describe('traceBitmap', () => {
  it('traces outer outlines clockwise and holes counter-clockwise', () => {
    const result = traceBitmap(ring);
    expect(result.paths.map(path => path.hole)).toEqual([false, true]);
    expect(signedArea(result.paths[0]!)).toBeGreaterThan(0);
    expect(signedArea(result.paths[1]!)).toBeLessThan(0);
    expect(result.stats).toMatchObject({ pathCount: 2, holeCount: 1 });
    expect(result.stats.nodeCount).toBe(result.stats.lineCount + result.stats.cubicCount);
  });

  it('reports coordinates in source pixels when upscaling', () => {
    const tiny = imageFrom(4, 4, (x, y) => x >= 1 && x < 3 && y >= 1 && y < 3);
    // A 2 x 2 square is below the scale the algorithm resolves corners at (a square needs sides of about 8 traced pixels).
    expect(toSvg(traceBitmap(tiny, { upscale: 1, minSpeckleArea: 0 }))).toContain('C');
    for (const upscale of [8, 16]) {
      expect(toSvg(traceBitmap(tiny, { upscale, resample: 'nearest', minSpeckleArea: 0 }))).toBe(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><path fill-rule="evenodd" d="M1 1L3 1L3 3L1 3Z"/></svg>');
    }
  });

  it('honours threshold, invert and an empty image', () => {
    const gray = imageFrom(8, 8, () => false);
    expect(traceBitmap(gray).paths).toEqual([]);
    expect(traceBitmap(gray, { invert: true }).paths).toHaveLength(1);
    expect(traceBitmap(ring, { threshold: 10 }).threshold).toBe(10);
  });

  it('gives a polygon with cornerThreshold 0 and only cubics when corners are disabled', () => {
    expect(traceBitmap(ring, { cornerThreshold: 0 }).stats.cubicCount).toBe(0);
    expect(traceBitmap(ring, { cornerThreshold: 2 }).stats.lineCount).toBe(0);
  });

  it('is deterministic: identical bytes across repeated runs in shuffled order', () => {
    const cases: [RgbaImage, TraceOptions][] = [
      [ring, {}], [ring, { mergeCurves: false }], [ring, { cornerThreshold: 0.6, curveTolerance: 0.5 }],
      [blobs(1), {}], [blobs(2), { ambiguity: 'majority' }], [blobs(3), { ambiguity: 'background', upscale: 2 }],
      [blobs(4), { minSpeckleArea: 5 }],
    ];
    const first = cases.map(([image, options]) => toSvg(traceBitmap(image, options)));
    const order = [5, 2, 0, 6, 3, 1, 4, 4, 0];
    for (const index of order) {
      const [image, options] = cases[index]!;
      const copy = { width: image.width, height: image.height, data: Uint8Array.from(image.data) };
      expect(toSvg(traceBitmap(copy, { ...options }))).toBe(first[index]);
    }
    expect(new Set(first).size).toBe(first.length);
  });

  it('produces finite, correctly oriented outlines on random blobs with every option set', () => {
    const settings: TraceOptions[] = [{}, { ambiguity: 'foreground' }, { ambiguity: 'right', mergeCurves: false },
      { cornerThreshold: 0 }, { cornerThreshold: 1.4, curveTolerance: 1 }, { upscale: 3, minSpeckleArea: 0 }];
    for (let seed = 20; seed < 40; seed++) {
      const result = traceBitmap(blobs(seed), settings[seed % settings.length]!);
      for (const path of result.paths) {
        expect(path.segments.length).toBeGreaterThan(0);
        for (const segment of path.segments) {
          const points = segment.kind === 'line' ? [segment.to] : [segment.c1, segment.c2, segment.to];
          for (const point of points) expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
        }
        expect(Math.sign(signedArea(path)), `seed ${seed}`).toBe(path.hole ? -1 : 1);
      }
    }
  });

  it('does not modify its input', () => {
    const image = blobs(9);
    const before = Uint8Array.from(image.data);
    traceBitmap(image);
    expect(Uint8Array.from(image.data)).toEqual(before);
  });
});
