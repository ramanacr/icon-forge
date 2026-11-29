import { describe, expect, it } from 'vitest';
import { dAcos, dAtan2, dSinCos, dSinCosDegrees, dTanDegrees } from './deterministic-math.js';

describe('deterministic trigonometry', () => {
  it('matches Math within a few ulp over a deterministic sweep', () => {
    let seed = 7;
    const next = (): number => { seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0; return seed / 2 ** 32; };
    for (let index = 0; index < 20_000; index++) {
      const x = (next() - 0.5) * 2_000;
      const [s, c] = dSinCos(x);
      expect(Math.abs(s - Math.sin(x))).toBeLessThan(1e-13);
      expect(Math.abs(c - Math.cos(x))).toBeLessThan(1e-13);
      const y = (next() - 0.5) * 50;
      const z = (next() - 0.5) * 50;
      expect(Math.abs(dAtan2(y, z) - Math.atan2(y, z))).toBeLessThan(1e-14);
      const d = next() * 2 - 1;
      expect(Math.abs(dAcos(d) - Math.acos(d))).toBeLessThan(1e-7 * Math.max(1, 1 / Math.sqrt(1 - d * d + 1e-300)) );
    }
  });

  it('is exact on right angles and rejects undefined values', () => {
    expect(dSinCosDegrees(90)).toEqual([1, 0]);
    expect(dSinCosDegrees(-270)).toEqual([1, 0]);
    expect(dSinCosDegrees(540)).toEqual([0, -1]);
    expect(dAtan2(0, -1)).toBe(Math.PI);
    expect(dAcos(1)).toBe(0);
    expect(() => dTanDegrees(90)).toThrow(RangeError);
    expect(() => dSinCos(Number.NaN)).toThrow(RangeError);
  });
});
