import { describe, expect, it } from 'vitest';
import { formatCoordinate, pathData, toSvg } from './svg.js';
import type { TraceResult } from './types.js';

const result: TraceResult = { width: 8, height: 4, threshold: 127, upscale: 1, stats: { pathCount: 2, holeCount: 1, lineCount: 4, cubicCount: 1, nodeCount: 5 },
  paths: [
    { hole: false, area: 32, start: { x: 0, y: 0 }, segments: [
      { kind: 'line', to: { x: 8, y: 0 } }, { kind: 'cubic', c1: { x: 8.33333, y: 1 }, c2: { x: 8.0004, y: 3 }, to: { x: 8, y: 4 } },
      { kind: 'line', to: { x: 0, y: 4 } }] },
    { hole: true, area: 1, start: { x: 1, y: 1 }, segments: [{ kind: 'line', to: { x: 1, y: 2 } }, { kind: 'line', to: { x: 1.0001, y: 2 } }] },
  ] };

describe('SVG output', () => {
  it('formats quantized coordinates from integers', () => {
    expect(formatCoordinate(1.23456)).toBe('1.235');
    expect(formatCoordinate(-0.0004)).toBe('0');
    expect(formatCoordinate(-2.5)).toBe('-2.5');
    expect(formatCoordinate(0.1 + 0.2)).toBe('0.3');
    expect(formatCoordinate(12, 1)).toBe('12');
    expect(formatCoordinate(12.04, 0.1)).toBe('12');
    expect(formatCoordinate(0.000123, 0.000001)).toBe('0.000123');
    expect(() => formatCoordinate(1, 0.002)).toThrow('trace.option-invalid: quantum');
    expect(() => formatCoordinate(Number.NaN)).toThrow(RangeError);
  });

  it('writes a minimal SVG with a viewBox, one even-odd path and no transforms', () => {
    const svg = toSvg(result);
    expect(svg).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 4"><path fill-rule="evenodd" '
      + 'd="M0 0L8 0C8.333 1 8 3 8 4L0 4ZM1 1L1 2Z"/></svg>');
    expect(svg).not.toContain('transform');
  });

  it('scales into a centred square grid', () => {
    expect(pathData(result, { gridSize: 16 })).toBe('M0 4L16 4C16.667 6 16.001 10 16 12L0 12ZM2 6L2 8Z');
    expect(toSvg(result, { gridSize: 24 })).toContain('viewBox="0 0 24 24"');
    expect(() => toSvg(result, { gridSize: 20 as 16 })).toThrow('trace.option-invalid: gridSize');
  });

  it('writes an empty SVG for an empty result', () => {
    expect(toSvg({ ...result, paths: [] })).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 4"></svg>');
  });
});
