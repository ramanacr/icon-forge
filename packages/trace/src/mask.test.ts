import { describe, expect, it } from 'vitest';
import { histogram, luminanceOverWhite, otsuLevel, thresholdImage, upscaleMask } from './mask.js';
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
    expect(resolveTraceOptions(Object.fromEntries([['upscale', undefined]]) as object).upscale).toBe(1);
  });
});
