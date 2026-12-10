import { describe, expect, it } from 'vitest';
import { autoUpscaleFactor, histogram, luminanceOverWhite, otsuLevel, prepareMask, smoothUpscaleMask, thresholdImage, upscaleMask } from './mask.js';
import { resolveTraceOptions } from './options.js';

const image = (pixels: number[][], width: number): { width: number; height: number; data: Uint8Array } =>
  ({ width, height: pixels.length / width, data: Uint8Array.from(pixels.flat()) });

describe('preprocessing', () => {
  it('composites over white with integer luminance', () => {
    const levels = luminanceOverWhite(image([[0, 0, 0, 0], [0, 0, 0, 255], [255, 255, 255, 255], [0, 0, 0, 128], [255, 0, 0, 255]], 5));
    expect(Array.from(levels)).toEqual([255, 0, 255, 127, 76]);
  });

  it('chooses the Otsu level between two modes, lowest on ties, 127 for a flat histogram', () => {
    const counts = new Float64Array(256);
    counts[20] = 50; counts[200] = 50;
    expect(otsuLevel(counts)).toBe(20);
    counts[30] = 10; counts[190] = 10;
    const level = otsuLevel(counts);
    expect(level).toBeGreaterThanOrEqual(30);
    expect(level).toBeLessThan(190);
    expect(otsuLevel(histogram(new Uint8Array(10).fill(9)))).toBe(127);
  });

  it('thresholds, inverts and reports the level', () => {
    const rgba = image([[0, 0, 0, 255], [255, 255, 255, 255], [100, 100, 100, 255], [0, 0, 0, 0]], 2);
    expect(Array.from(thresholdImage(rgba, 'otsu', false).mask.bits)).toEqual([1, 0, 1, 0]);
    expect(Array.from(thresholdImage(rgba, 99, false).mask.bits)).toEqual([1, 0, 0, 0]);
    expect(Array.from(thresholdImage(rgba, 99, true).mask.bits)).toEqual([0, 1, 1, 1]);
    expect(thresholdImage(rgba, 42, false).level).toBe(42);
  });

  it('upscales by nearest neighbour', () => {
    const scaled = upscaleMask({ width: 2, height: 1, bits: Uint8Array.from([1, 0]) }, 2);
    expect([scaled.width, scaled.height, Array.from(scaled.bits)]).toEqual([4, 2, [1, 1, 0, 0, 1, 1, 0, 0]]);
  });

  it('rejects malformed images and options with stable codes', () => {
    expect(() => thresholdImage({ width: 2, height: 2, data: new Uint8Array(15) }, 'otsu', false)).toThrow('trace.image-invalid: length');
    expect(() => thresholdImage({ width: 0, height: 2, data: new Uint8Array(0) }, 'otsu', false)).toThrow('trace.image-invalid: size');
    expect(() => thresholdImage({ width: 1, height: 1, data: [0, 0, 0, 0] as unknown as Uint8Array }, 'otsu', false))
      .toThrow('trace.image-invalid: data');
    expect(() => resolveTraceOptions({ threshold: 256 })).toThrow('trace.option-invalid: threshold');
    expect(() => resolveTraceOptions({ threshold: 1.5 })).toThrow('trace.option-invalid: threshold');
    expect(() => resolveTraceOptions({ upscale: 0 })).toThrow('trace.option-invalid: upscale');
    expect(() => resolveTraceOptions({ upscale: 17 })).toThrow('trace.option-invalid: upscale');
    expect(() => resolveTraceOptions({ minSpeckleArea: -1 })).toThrow('trace.option-invalid: minSpeckleArea');
    expect(() => resolveTraceOptions({ cornerThreshold: Number.NaN })).toThrow('trace.option-invalid: cornerThreshold');
    expect(() => resolveTraceOptions({ curveTolerance: -0.1 })).toThrow('trace.option-invalid: curveTolerance');
    expect(() => resolveTraceOptions({ ambiguity: 'random' as never })).toThrow('trace.option-invalid: ambiguity');
    expect(() => resolveTraceOptions({ upscale: 'big' as never })).toThrow('trace.option-invalid: upscale');
    expect(() => resolveTraceOptions({ resample: 'bilinear' as never })).toThrow('trace.option-invalid: resample');
    expect(resolveTraceOptions(Object.fromEntries([['upscale', undefined]]) as object)).toMatchObject({ upscale: 'auto', resample: 'smooth' });
  });
});

describe('smooth upscale (T2)', () => {
  const grey = (width: number, height: number, level: (x: number, y: number) => number): { width: number; height: number; data: Uint8Array } => {
    const data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.fill(level(x, y), (y * width + x) * 4, (y * width + x) * 4 + 3);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    return { width, height, data };
  };

  it('resolves the auto factor from the longest side: 1 above 64 px, otherwise enough to reach 160', () => {
    expect([8, 16, 24, 32, 48, 64, 65, 192].map(side => autoUpscaleFactor(side, 4))).toEqual([16, 10, 7, 5, 4, 3, 1, 1]);
    expect(autoUpscaleFactor(10, 40)).toBe(4);
  });

  it('keeps a flat image flat and never changes the decision at an exact source pixel level', () => {
    const levels = new Uint8Array(9).fill(100);
    expect(Array.from(smoothUpscaleMask(levels, 3, 3, 4, 100, false).bits).every(bit => bit === 1)).toBe(true);
    expect(Array.from(smoothUpscaleMask(levels, 3, 3, 4, 99, false).bits).every(bit => bit === 0)).toBe(true);
    expect(Array.from(smoothUpscaleMask(levels, 3, 3, 4, 99, true).bits).every(bit => bit === 1)).toBe(true);
  });

  it('puts the edge of an anti-aliased step where its coverage says, finer than a source pixel', () => {
    // One row, luminance 0 | 64 | 255: the middle pixel is three quarters ink, so the edge sits about three quarters of the way into it.
    const levels = Uint8Array.from([0, 64, 255, 255, 255, 255]);
    const smooth = smoothUpscaleMask(levels, 6, 1, 8, 127, false);
    const bits = Array.from(smooth.bits).slice(0, 48); // first row
    expect(bits.slice(0, 8)).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    const firstBackground = bits.indexOf(0);
    expect(firstBackground).toBeGreaterThan(8); // inside the second source pixel
    expect(firstBackground).toBeLessThan(16);
    expect(bits.slice(firstBackground).every(bit => bit === 0)).toBe(true);
    // Nearest neighbour can only place it on a source pixel boundary.
    const nearest = prepareMask(grey(6, 1, x => levels[x]!), 127, false, 8, 'nearest').mask;
    expect(Array.from(nearest.bits).indexOf(0) % 8).toBe(0);
    expect(firstBackground % 8).not.toBe(0);
  });

  it('is symmetric and deterministic', () => {
    const levels = Uint8Array.from([255, 255, 255, 255, 0, 10, 250, 255, 255, 0, 0, 255, 255, 255, 255, 255]);
    const a = smoothUpscaleMask(levels, 4, 4, 5, 127, false);
    const b = smoothUpscaleMask(Uint8Array.from(levels), 4, 4, 5, 127, false);
    expect(Array.from(a.bits)).toEqual(Array.from(b.bits));
    const flipped = Uint8Array.from(levels.map((_, i) => levels[(Math.floor(i / 4)) * 4 + 3 - (i % 4)]!));
    const mirrored = smoothUpscaleMask(flipped, 4, 4, 5, 127, false);
    for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) expect(mirrored.bits[y * 20 + x]).toBe(a.bits[y * 20 + 19 - x]);
  });

  it('prepareMask reduces to the plain threshold at factor 1 and rejects oversized results', () => {
    const picture = grey(3, 2, x => (x === 1 ? 0 : 255));
    expect(Array.from(prepareMask(picture, 'otsu', false, 1, 'smooth').mask.bits)).toEqual([0, 1, 0, 0, 1, 0]);
    expect(() => smoothUpscaleMask(new Uint8Array(1000 * 1000), 1000, 1000, 8, 127, false)).toThrow('trace.image-invalid: too large');
  });
});
