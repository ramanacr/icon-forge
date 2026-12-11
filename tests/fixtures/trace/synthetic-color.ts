// Synthetic colour bitmaps for the colour-tracer tests (ADR-030, T3). Pixels are anti-aliased with 4 x 4 supersampling and blended in sRGB
// (like a browser canvas does), with exact arithmetic and no trigonometry, so the bitmaps are identical everywhere.
import type { RgbaImage } from '../../../packages/trace/src/index.js';

type Inside = (x: number, y: number) => boolean;
export interface Shape { readonly color: string; readonly inside: Inside }

export interface ColorCase {
  readonly name: string;
  /** Number of palette colours the case is traced with (the shapes' colours, background excluded). */
  readonly colors: number;
  readonly image: RgbaImage;
  /** Background: opaque colour, or transparent. */
  readonly background: string | null;
  /** Shapes in painting order (first is lowest); exact reference for IoU at `size * upscale`. */
  readonly shapes: readonly Shape[];
  readonly upscale: number;
}

const rgbOf = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

/** Which shape is on top at a point: index into `shapes`, or -1 for the background. */
export function topShape(shapes: readonly Shape[], x: number, y: number): number {
  for (let index = shapes.length - 1; index >= 0; index--) if (shapes[index]!.inside(x, y)) return index;
  return -1;
}

/** Anti-aliased rendering: average of 4 x 4 samples per pixel (colours blended as straight sRGB values, alpha = coverage when transparent). */
export function render(width: number, height: number, shapes: readonly Shape[], background: string | null): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  const bg = background ? rgbOf(background) : null;
  const colours = shapes.map(shape => rgbOf(shape.color));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let r = 0; let g = 0; let b = 0; let covered = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
      const top = topShape(shapes, x + (sx + 0.5) / 4, y + (sy + 0.5) / 4);
      const c = top >= 0 ? colours[top]! : bg;
      if (!c) continue;
      r += c[0]; g += c[1]; b += c[2]; covered++;
    }
    const at = (y * width + x) * 4;
    if (covered === 0) continue;
    data[at] = Math.floor((2 * r + covered) / (2 * covered));
    data[at + 1] = Math.floor((2 * g + covered) / (2 * covered));
    data[at + 2] = Math.floor((2 * b + covered) / (2 * covered));
    data[at + 3] = Math.round((255 * covered) / 16);
  }
  return { width, height, data };
}

const disc = (cx: number, cy: number, r: number): Inside => (x, y) => (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r;
const box = (x0: number, y0: number, x1: number, y1: number): Inside => (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
const not = (a: Inside, b: Inside): Inside => (x, y) => a(x, y) && !b(x, y);
function polygon(points: readonly (readonly [number, number])[]): Inside {
  return (x, y) => {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [xi, yi] = points[i]!; const [xj, yj] = points[j]!;
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };
}

const make = (name: string, size: number, shapes: readonly Shape[], background: string | null, colors: number, upscale = 1): ColorCase =>
  ({ name, colors, image: render(size, size, shapes, background), background, shapes, upscale });

/**
 * Coloured test icons, all anti-aliased. `duo-badge-64`: orange disc with a navy ring on white (2 colours). `tri-flag-96`: three flat
 * colours on transparent. `quad-logo-96`: a logo-like mark in four colours on white. `aa-tri-24`: three colours on a 24 px canvas
 * (traced at the automatic 7x).
 */
export const COLOR_CASES: readonly ColorCase[] = [
  make('duo-badge-64', 64, [
    { color: '#12263f', inside: not(disc(32, 32, 28), disc(32, 32, 20)) },
    { color: '#f58e4a', inside: disc(32, 32, 17) },
  ], '#ffffff', 2),
  make('tri-flag-96', 96, [
    { color: '#d62839', inside: box(12, 14, 84, 38) },
    { color: '#f4d35e', inside: box(12, 38, 84, 58) },
    { color: '#1f6feb', inside: polygon([[12, 58], [84, 58], [48, 86]]) },
  ], null, 3),
  make('quad-logo-96', 96, [
    { color: '#0b6e4f', inside: not(disc(48, 44, 38), disc(48, 44, 20)) },
    { color: '#f4a261', inside: disc(48, 44, 14) },
    { color: '#264653', inside: box(14, 78, 82, 88) },
    { color: '#e63946', inside: polygon([[48, 2], [58, 14], [38, 14]]) },
  ], '#ffffff', 4),
  make('aa-tri-24', 24, [
    { color: '#6a4c93', inside: disc(12, 12, 10.5) },
    { color: '#ffca3a', inside: disc(12, 12, 6) },
    { color: '#1982c4', inside: box(10.5, 3, 13.5, 21) },
  ], null, 3, 7),
];

/** The shape that paints each pixel centre of the source at `factor` times its size: shape index, or -1 for background. */
export function referenceLabels(c: ColorCase, factor: number): Int8Array {
  const side = c.image.width * factor;
  const out = new Int8Array(side * c.image.height * factor);
  for (let y = 0; y < c.image.height * factor; y++) for (let x = 0; x < side; x++) out[y * side + x] = topShape(c.shapes, (x + 0.5) / factor, (y + 0.5) / factor);
  return out;
}
