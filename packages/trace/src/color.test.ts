import { describe, expect, it } from 'vitest';
import { SRGB_TO_LINEAR, cubeRoot, hexOf, toOklab } from './color.js';

describe('colour maths', () => {
  it('builds the sRGB transfer table without Math.pow, matching published values', () => {
    expect(SRGB_TO_LINEAR).toHaveLength(256);
    expect(SRGB_TO_LINEAR[0]).toBe(0);
    expect(SRGB_TO_LINEAR[255]).toBeCloseTo(1, 14);
    expect(SRGB_TO_LINEAR[128]).toBeCloseTo(0.21586050011389926, 12);
    expect(SRGB_TO_LINEAR[10]).toBeCloseTo(0.0030352698354883754, 14); // linear segment: 10 / 255 / 12.92
    expect(SRGB_TO_LINEAR[11]).toBeCloseTo(0.0033465357638991602, 14);
    for (let value = 1; value < 256; value++) expect(SRGB_TO_LINEAR[value]!).toBeGreaterThan(SRGB_TO_LINEAR[value - 1]!);
  });

  it('takes cube roots by Newton iteration', () => {
    for (const x of [1e-9, 1e-6, 0.001, 0.0123, 0.2, 0.5, 0.9999, 1, 1.0001, 7, 8, 1000]) {
      const y = cubeRoot(x);
      expect(Math.abs(y * y * y - x) / x, `cbrt(${x})`).toBeLessThan(1e-11);
    }
    expect(cubeRoot(0)).toBe(0);
    expect(cubeRoot(-1)).toBe(0);
  });

  it('converts sRGB to OKLab (Ottosson reference values)', () => {
    const lab = new Float64Array(3);
    const check = (r: number, g: number, b: number, expected: number[]): void => {
      toOklab(r, g, b, lab, 0);
      expected.forEach((value, index) => expect(lab[index]!, `${r},${g},${b}[${index}]`).toBeCloseTo(value, 3));
    };
    check(255, 255, 255, [1, 0, 0]);
    check(0, 0, 0, [0, 0, 0]);
    check(255, 0, 0, [0.62796, 0.22486, 0.1258]);
    check(0, 255, 0, [0.86644, -0.23389, 0.1795]);
    check(0, 0, 255, [0.45201, -0.03245, -0.31153]);
  });

  it('prints lower-case hex', () => {
    expect(hexOf({ r: 31, g: 111, b: 235 })).toBe('#1f6feb');
    expect(hexOf({ r: 0, g: 0, b: 0 })).toBe('#000000');
    expect(hexOf({ r: 255, g: 255, b: 255 })).toBe('#ffffff');
  });
});
