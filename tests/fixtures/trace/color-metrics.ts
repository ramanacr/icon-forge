// Measurements for the colour tracer tests and the evaluation (ADR-030, T3): classify a rendered traced icon back into palette colours and
// compare each colour with the exact shape it came from.
import type { ColorCase } from './synthetic-color.js';
import { referenceLabels } from './synthetic-color.js';

export interface Rgba { readonly width: number; readonly height: number; readonly data: Uint8Array | Uint8ClampedArray }
export const hexToRgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

/** Per pixel: the index of the nearest `colors` entry, or -1 when the pixel is under half coverage. */
export function classifyRendered(pixels: Rgba, colors: readonly string[]): Int8Array {
  const rgb = colors.map(hexToRgb);
  const out = new Int8Array(pixels.width * pixels.height).fill(-1);
  for (let index = 0; index < out.length; index++) {
    if (pixels.data[index * 4 + 3]! < 128) continue;
    let best = -1; let bestDistance = Infinity;
    rgb.forEach(([r, g, b], c) => {
      const d = (pixels.data[index * 4]! - r) ** 2 + (pixels.data[index * 4 + 1]! - g) ** 2 + (pixels.data[index * 4 + 2]! - b) ** 2;
      if (d < bestDistance) { bestDistance = d; best = c; }
    });
    out[index] = best;
  }
  return out;
}

/** The palette colour (index) closest to each shape colour of a case, so a recovered colour can be compared with the shape it stands for. */
export function shapeToPalette(c: ColorCase, palette: readonly string[]): number[] {
  const rgb = palette.map(hexToRgb);
  return c.shapes.map(shape => {
    const [r, g, b] = hexToRgb(shape.color);
    let best = -1; let bestDistance = Infinity;
    rgb.forEach(([pr, pg, pb], index) => {
      const d = (pr - r) ** 2 + (pg - g) ** 2 + (pb - b) ** 2;
      if (d < bestDistance) { bestDistance = d; best = index; }
    });
    return best;
  });
}

/** The scale (pixels per source pixel) the traced SVG is rendered at and compared with the exact shapes. */
export const IOU_SCALE = 4;

/** Intersection over union of each shape of the case against the rendered, re-classified trace (rendered at IOU_SCALE times the source size). */
export function perColorIou(c: ColorCase, rendered: Rgba, palette: readonly string[]): number[] {
  const reference = referenceLabels(c, IOU_SCALE);
  const classified = classifyRendered(rendered, palette);
  const mapping = shapeToPalette(c, palette);
  return c.shapes.map((_, shape) => {
    let both = 0; let either = 0;
    for (let index = 0; index < reference.length; index++) {
      const a = reference[index] === shape; const b = classified[index] === mapping[shape];
      if (a && b) both++;
      if (a || b) either++;
    }
    return either === 0 ? 1 : both / either;
  });
}
