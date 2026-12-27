// Synthetic, deterministic pointer recordings for the sketch tests (ADR-037). Hand-drawn wobble and jitter come from a
// fixed-seed PRNG; sine and cosine are our own polynomials (the package bans transcendental Math), so the recordings are
// identical in every engine. Not exported from the package entry.
import type { SketchSample } from './types.js';

/** Mulberry32: a small 32-bit PRNG (public domain idea; our own transcription). Returns numbers in [0, 1). */
export function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TWO_PI = 2 * Math.PI;

/** Sine by range reduction and its Taylor series to x^21 (error below 1e-9 on [-π, π]). */
export function sinPoly(value: number): number {
  const x = value - TWO_PI * Math.round(value / TWO_PI);
  const x2 = x * x;
  let term = x; let sum = x;
  for (let k = 1; k <= 10; k++) { term *= -x2 / ((2 * k) * (2 * k + 1)); sum += term; }
  return sum;
}
export const cosPoly = (value: number): number => sinPoly(value + Math.PI / 2);

export interface Recording {
  name: string;
  /** One or more strokes, each a list of samples in 24-unit grid coordinates. */
  strokes: SketchSample[][];
  /** Expected recognised kind per stroke (null: freehand). */
  expect: (string | null)[];
}

interface DrawOptions { seed: number; wobble?: number; jitter?: number; step?: number; t0?: number }

/**
 * Sample a curve given as a function of s in [0, 1] with a hand-drawn look: low-frequency wobble (three random-phase sines
 * across the stroke, normal to nothing in particular) plus per-sample jitter, at a speed that varies along the stroke.
 */
export function draw(curve: (s: number) => [number, number], length: number, options: DrawOptions): SketchSample[] {
  const random = prng(options.seed);
  const wobble = options.wobble ?? 0.12;
  const jitter = options.jitter ?? 0.05;
  const step = options.step ?? 0.15;
  const phases = [random() * TWO_PI, random() * TWO_PI, random() * TWO_PI, random() * TWO_PI, random() * TWO_PI, random() * TWO_PI];
  const count = Math.max(2, Math.round(length / step));
  const out: SketchSample[] = [];
  let t = options.t0 ?? 0;
  let s = 0;
  for (;;) {
    const [x, y] = curve(Math.min(1, s));
    const wx = wobble * (0.6 * sinPoly(2.1 * TWO_PI * s + phases[0]!) + 0.3 * sinPoly(5.3 * TWO_PI * s + phases[1]!) + 0.1 * sinPoly(11.7 * TWO_PI * s + phases[2]!));
    const wy = wobble * (0.6 * sinPoly(1.7 * TWO_PI * s + phases[3]!) + 0.3 * sinPoly(4.9 * TWO_PI * s + phases[4]!) + 0.1 * sinPoly(12.3 * TWO_PI * s + phases[5]!));
    out.push({ x: x + wx + (random() - 0.5) * 2 * jitter, y: y + wy + (random() - 0.5) * 2 * jitter, t, pressure: 0.5 });
    t += 8;
    if (s >= 1) break;
    // Faster in the middle of the stroke, slower at its ends, plus noise in the sampling interval.
    const speed = 0.4 + 0.9 * sinPoly(Math.PI * s);
    s = Math.min(1, s + (1 / count) * speed * (0.7 + 0.6 * random()));
  }
  return out;
}

/** A polyline as a curve of s (uniform in arc length). */
export function polylineCurve(points: [number, number][]): { curve: (s: number) => [number, number]; length: number } {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    const dx = points[i]![0] - points[i - 1]![0]; const dy = points[i]![1] - points[i - 1]![1];
    lengths.push(lengths[i - 1]! + Math.sqrt(dx * dx + dy * dy));
  }
  const total = lengths[lengths.length - 1]!;
  return {
    length: total,
    curve: (s) => {
      const target = s * total;
      let i = 1;
      while (i < points.length - 1 && lengths[i]! < target) i++;
      const a = points[i - 1]!; const b = points[i]!;
      const span = lengths[i]! - lengths[i - 1]!;
      const f = span > 0 ? (target - lengths[i - 1]!) / span : 0;
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    },
  };
}

function ellipseCurve(cx: number, cy: number, rx: number, ry: number, start: number, sweep: number): { curve: (s: number) => [number, number]; length: number } {
  return { length: Math.abs(sweep) * (rx + ry) / 2, curve: s => [cx + rx * cosPoly(start + sweep * s), cy + ry * sinPoly(start + sweep * s)] };
}

function roundedRectCurve(x: number, y: number, w: number, h: number, r: number): { curve: (s: number) => [number, number]; length: number } {
  const points: [number, number][] = [];
  const corner = (cx: number, cy: number, from: number): void => {
    for (let k = 0; k <= 8; k++) { const a = from + (Math.PI / 2) * (k / 8); points.push([cx + r * cosPoly(a), cy + r * sinPoly(a)]); }
  };
  points.push([x + w / 2, y]);
  corner(x + w - r, y + r, -Math.PI / 2);
  corner(x + w - r, y + h - r, 0);
  corner(x + r, y + h - r, Math.PI / 2);
  corner(x + r, y + r, Math.PI);
  points.push([x + w / 2 + 0.4, y + 0.1]);
  return polylineCurve(points);
}

const stroke = (shape: { curve: (s: number) => [number, number]; length: number }, options: DrawOptions): SketchSample[] => draw(shape.curve, shape.length, options);

/** The heart curve x = 16 sin³ t, y = 13 cos t − 5 cos 2t − 2 cos 3t − cos 4t, scaled into the grid (y down). */
function heartCurve(): { curve: (s: number) => [number, number]; length: number } {
  const points: [number, number][] = [];
  for (let k = 0; k <= 200; k++) {
    const t = (k / 200) * TWO_PI;
    const sn = sinPoly(t);
    const x = 16 * sn * sn * sn;
    const y = 13 * cosPoly(t) - 5 * cosPoly(2 * t) - 2 * cosPoly(3 * t) - cosPoly(4 * t);
    points.push([12 + x * 0.5, 11.5 - y * 0.5]);
  }
  return polylineCurve(points);
}

/** A letter S: an upper arc turning left over the top and a lower arc turning right under the bottom (radius 4). */
function sCurve(): { curve: (s: number) => [number, number]; length: number } {
  const points: [number, number][] = [];
  const sweep = 1.5 * Math.PI - 0.35;
  for (let k = 0; k <= 60; k++) { const a = -0.35 - sweep * (k / 60); points.push([12 + 4 * cosPoly(a), 8 + 4 * sinPoly(a)]); }
  for (let k = 1; k <= 60; k++) { const a = -0.5 * Math.PI + sweep * (k / 60); points.push([12 + 4 * cosPoly(a), 16 + 4 * sinPoly(a)]); }
  return polylineCurve(points);
}

export const RECORDINGS: Recording[] = [
  { name: 'jittery-line', strokes: [stroke(polylineCurve([[4.3, 12.3], [19.7, 11.6]]), { seed: 1, wobble: 0.12, jitter: 0.08 })], expect: ['line'] },
  { name: 'diagonal-line', strokes: [stroke(polylineCurve([[5.2, 18.7], [18.6, 5.6]]), { seed: 2 })], expect: ['line'] },
  { name: 'circle', strokes: [stroke(ellipseCurve(12.1, 11.9, 7.6, 7.4, 0.3, TWO_PI + 0.25), { seed: 3, wobble: 0.18 })], expect: ['circle'] },
  { name: 'ellipse', strokes: [stroke(ellipseCurve(12, 12, 8.5, 5, -2, TWO_PI + 0.1), { seed: 4 })], expect: ['ellipse'] },
  { name: 'rough-square', strokes: [stroke(polylineCurve([[5.2, 5.1], [18.9, 4.9], [19.1, 19.2], [4.8, 18.9], [5.1, 5.4]]), { seed: 5, wobble: 0.15 })], expect: ['rect'] },
  { name: 'rounded-rect', strokes: [stroke(roundedRectCurve(4, 6, 16, 12, 2.2), { seed: 6 })], expect: ['roundedRect'] },
  { name: 'triangle', strokes: [stroke(polylineCurve([[12, 4.5], [19.5, 18.5], [4.5, 18.6], [11.8, 4.8]]), { seed: 7 })], expect: ['triangle'] },
  { name: 'arc', strokes: [stroke(ellipseCurve(12, 14, 7, 7, Math.PI * 1.05, Math.PI * 0.9), { seed: 8 })], expect: ['arc'] },
  { name: 'check-mark', strokes: [stroke(polylineCurve([[5, 12.5], [10, 17.5], [19.5, 6.5]]), { seed: 9 })], expect: ['polyline'] },
  { name: 's-curve', strokes: [stroke(sCurve(), { seed: 10 })], expect: [null] },
  { name: 'nearly-closed-loop', strokes: [stroke({ length: 40, curve: s => { const a = 0.4 + (TWO_PI - 0.12) * s; const r = 6.5 + 1.3 * sinPoly(3 * a); return [12 + r * cosPoly(a), 12 + r * sinPoly(a)]; } }, { seed: 11 })], expect: [null] },
  { name: 'house', strokes: [stroke(polylineCurve([[6, 20], [6, 11], [12, 5], [18, 11], [18, 20], [6.2, 19.8]]), { seed: 12 })], expect: ['polygon'] },
  { name: 'heart', strokes: [stroke(heartCurve(), { seed: 13, wobble: 0.1 })], expect: [null] },
  { name: 'magnifier', strokes: [
    stroke(ellipseCurve(10, 10, 5.6, 5.4, -0.8, TWO_PI + 0.2), { seed: 14 }),
    stroke(polylineCurve([[14.1, 14.2], [19.6, 19.4]]), { seed: 15, t0: 5000 }),
  ], expect: ['circle', 'line'] },
];
