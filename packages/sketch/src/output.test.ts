import { describe, expect, it } from 'vitest';
import { quantize } from '@iconforge/project-model';
import { resolveSketchOptions } from './options.js';
import { paintFor, q, rotation, subpathOf } from './output.js';

describe('output node data', () => {
  it('quantises to the project quantum and the model accepts the result unchanged', () => {
    for (const v of [0.0005, 1.23456, -2.0004999, 12.3455, 1e-7, -1e-7, 23.9999]) {
      expect(quantize(q(v), 3)).toBe(q(v));
      expect(Math.abs(q(v) - v)).toBeLessThanOrEqual(0.0005 + 1e-12);
    }
    expect(Object.is(q(-1e-7), 0)).toBe(true);
    expect(quantize(q(0.70710678, 6), 6)).toBe(0.707107);
  });

  it('drops segments that quantise to nothing and the implicit closing line', () => {
    const sub = subpathOf({ x: 1, y: 1 }, [
      { kind: 'line', from: { x: 1, y: 1 }, to: { x: 1.0001, y: 1 } },
      { kind: 'line', from: { x: 1, y: 1 }, to: { x: 5, y: 1 } },
      { kind: 'cubics', cubics: [{ p0: { x: 5, y: 1 }, p1: { x: 5, y: 3 }, p2: { x: 3, y: 5 }, p3: { x: 1, y: 5 } }] },
      { kind: 'line', from: { x: 1, y: 5 }, to: { x: 1, y: 1 } },
    ], true);
    expect(sub).toEqual({ start: [1, 1], closed: true, segments: [{ k: 'L', to: [5, 1] }, { k: 'C', c1: [5, 3], c2: [3, 5], to: [1, 5] }] });
  });

  it('strokes open and outline shapes; fills closed shapes in fill mode without a stroke', () => {
    const outline = resolveSketchOptions();
    expect(paintFor(outline, true)).toEqual({ fill: { kind: 'none' }, stroke: { paint: { kind: 'token', token: 'currentColor' }, width: 1.75, cap: 'round', join: 'round', miterLimit: 4 } });
    const filled = resolveSketchOptions({ style: { visualLanguage: 'filled' } });
    expect(filled.closedStrokes).toBe('fill');
    expect(paintFor(filled, true)).toEqual({ fill: { kind: 'token', token: 'currentColor' } });
    expect(paintFor(filled, false).stroke?.width).toBe(1.75);
  });

  it('writes a rotation with a 6-decimal linear part', () => {
    expect(rotation({ x: Math.SQRT1_2, y: Math.SQRT1_2 }, { x: 12.00049, y: 3 })).toEqual([0.707107, 0.707107, -0.707107, 0.707107, 12, 3]);
  });
});
