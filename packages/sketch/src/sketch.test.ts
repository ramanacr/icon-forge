import { describe, expect, it } from 'vitest';
import { fitStroke, resolveSketchOptions, sketchStyleFromDesignSystem, SKETCH_VERSION, type SketchSample } from './index.js';
import { RECORDINGS, prng } from './test-recordings.js';
import { cross, dot, sub, unit } from './vec.js';

const recording = (name: string): SketchSample[] => RECORDINGS.find(r => r.name === name)!.strokes[0]!;

describe('fitStroke', () => {
  it('returns null without a usable sample and a dot for a tap', () => {
    expect(fitStroke([])).toBeNull();
    expect(fitStroke([{ x: Number.NaN, y: 1, t: 0 }])).toBeNull();
    const tap = fitStroke([{ x: 7.1, y: 8.9, t: 0 }, { x: 7.15, y: 8.95, t: 8 }])!;
    expect(tap.node).toEqual({ type: 'ellipse', visible: true, locked: false, cx: 7, cy: 9, rx: 0.875, ry: 0.875, fill: { kind: 'token', token: 'currentColor' } });
    expect(tap.freehand).toEqual(tap.node);
  });

  it('keeps the freehand fit next to the recognised primitive (undo snap)', () => {
    const result = fitStroke(recording('circle'))!;
    expect(result.recognized?.kind).toBe('circle');
    expect(result.node).toBe(result.recognized!.node);
    expect(result.freehand.type).toBe('path');
    expect(result.closed).toBe(true);
  });

  it('assist toggles: shapes off keeps the freehand fit; straighten off still allows a line as a shape', () => {
    const off = fitStroke(recording('circle'), { shapes: { enabled: false } })!;
    expect(off.recognized).toBeNull();
    expect(off.node).toEqual(off.freehand);
    expect(fitStroke(recording('jittery-line'), { straighten: { enabled: false }, shapes: { kinds: ['circle'] } })!.recognized).toBeNull();
    expect(fitStroke(recording('jittery-line'), { straighten: { enabled: false } })!.recognized?.kind).toBe('line');
    expect(fitStroke(recording('circle'), { shapes: { threshold: 0.99 } })!.recognized).toBeNull();
  });

  it('angle snap can be turned off', () => {
    const line = fitStroke(recording('jittery-line'), { straighten: { angleSnap: false }, snap: { grid: { enabled: false }, guides: { enabled: false } } })!.node;
    expect(line.type).toBe('line');
    if (line.type === 'line') expect(line.y1).not.toBe(line.y2);
  });

  it('closed strokes in a filled set become filled shapes; open strokes stay strokes; the caller can override', () => {
    const filled = { style: { visualLanguage: 'filled' as const } };
    const heart = fitStroke(recording('heart'), filled)!.node;
    expect(heart).toMatchObject({ type: 'path', fill: { kind: 'token', token: 'currentColor' } });
    expect('stroke' in heart && heart.stroke).toBeFalsy();
    expect(fitStroke(recording('check-mark'), filled)!.node).toMatchObject({ fill: { kind: 'none' }, stroke: { width: 1.75 } });
    expect(fitStroke(recording('heart'), { ...filled, closedStrokes: 'stroke' })!.node).toMatchObject({ fill: { kind: 'none' }, stroke: { width: 1.75 } });
  });

  it('uses the design system: grid, stroke, roundness and paint token', () => {
    const style = sketchStyleFromDesignSystem({ grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 }, style: 'outline',
      stroke: { width: 2, cap: 'square', join: 'miter', miterLimit: 10 }, cornerRadius: 3, defaultPaintToken: 'ink', naming: { pattern: 'kebab', reserved: [] }, severities: {} });
    const node = fitStroke(recording('s-curve'), { style })!.node;
    expect(node).toMatchObject({ stroke: { paint: { kind: 'token', token: 'ink' }, width: 2, cap: 'square', join: 'miter', miterLimit: 10 } });
    expect(resolveSketchOptions({ style: { grid: { width: 48, height: 48 } } })).toMatchObject({ unit: 2, tolerance: 0.24, style: { safeArea: { top: 4 } } });
  });

  it('a later stroke joins the end of an earlier one within the endpoint radius', () => {
    const start = { x: 5.3, y: 12.4 };
    const samples = Array.from({ length: 60 }, (_, i) => ({ x: start.x + i * 0.2, y: start.y + (i * i) / 400, t: i * 8 }));
    const result = fitStroke(samples, { shapes: { enabled: false }, straighten: { enabled: false }, snap: { endpoints: { points: [{ x: 5.111, y: 12.777 }] } } })!;
    expect(result.freehandSnaps[0]).toMatchObject({ at: 'start', target: 'endpoint', endpoint: 0 });
    expect(result.node.type === 'path' && result.node.path[0]!.start).toEqual([5.111, 12.777]);
  });

  it('freehand curves are G1 at every join that is not a corner', () => {
    const result = fitStroke(recording('s-curve'), { shapes: { enabled: false } })!;
    expect(result.stats.corners).toBe(0);
    const node = result.node;
    if (node.type !== 'path') throw new Error('path expected');
    const segments = node.path[0]!.segments;
    let previous = node.path[0]!.start;
    for (let i = 1; i < segments.length; i++) {
      const a = segments[i - 1]!; const b = segments[i]!;
      if (a.k !== 'C' || b.k !== 'C') continue;
      const into = unit(sub({ x: a.to[0], y: a.to[1] }, { x: a.c2[0], y: a.c2[1] }));
      const out = unit(sub({ x: b.c1[0], y: b.c1[1] }, { x: a.to[0], y: a.to[1] }));
      expect(Math.abs(cross(into, out)), `join ${i}`).toBeLessThan(0.01); // quantisation only
      expect(dot(into, out)).toBeGreaterThan(0);
      previous = a.to;
    }
    expect(previous).toBeDefined();
  });

  it('is deterministic: the same samples, shuffled or not, give byte-identical output', () => {
    const samples = recording('heart');
    const once = JSON.stringify(fitStroke(samples));
    const random = prng(99);
    const shuffled = [...samples];
    for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!]; }
    expect(JSON.stringify(fitStroke(shuffled))).toBe(once);
    expect(JSON.stringify(fitStroke(samples))).toBe(once);
    expect(SKETCH_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('accepts already resolved options', () => {
    const options = resolveSketchOptions({ smoothing: 3 });
    expect(JSON.stringify(fitStroke(recording('arc'), options))).toBe(JSON.stringify(fitStroke(recording('arc'), { smoothing: 3 })));
  });

  it('every smoothing level gives a valid fit within a bounded deviation', () => {
    for (const smoothing of [0, 1, 2, 3] as const) {
      const result = fitStroke(recording('nearly-closed-loop'), { smoothing })!;
      expect(result.closed).toBe(true);
      expect(result.stats.maxDeviation).toBeLessThan(0.4);
    }
  });
});
