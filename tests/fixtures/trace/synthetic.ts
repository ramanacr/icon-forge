// Synthetic bitmaps for the tracer goldens, round trip and quality tests (ADR-030). Pixels are sampled at their centres with
// exact arithmetic (no trigonometry), so the bitmaps are identical everywhere.
import type { RgbaImage } from '../../../packages/trace/src/index.js';

export interface SyntheticCase {
  readonly name: string;
  readonly image: RgbaImage;
  /** Upscale used when tracing (the tiny icon is traced at 8x). */
  readonly upscale: number;
  /** Resampling of the upscale. Default smooth (the tracer default); the pixel-art icon is traced with `nearest`. */
  readonly resample?: 'smooth' | 'nearest';
  /** For anti-aliased inputs: the exact shape at `size * upscale` pixels, the reference the traced result is compared with. */
  readonly reference?: Uint8Array;
}

type Inside = (x: number, y: number) => boolean;

/** Opaque black on transparent, or on opaque white when `background` is true. */
function raster(width: number, height: number, inside: Inside, background = false): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      if (inside(x + 0.5, y + 0.5)) { data[offset + 3] = 255; continue; }
      if (background) data.fill(255, offset, offset + 4);
    }
  }
  return { width, height, data };
}

/** Anti-aliased rendering (black ink on transparent) of a shape given in target pixels: 4 x 4 samples per pixel give the alpha. */
function antialiased(size: number, inside: Inside): RgbaImage {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let hits = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (inside(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4)) hits++;
    data[(y * size + x) * 4 + 3] = Math.round((255 * hits) / 16);
  }
  return { width: size, height: size, data };
}

/** The exact shape sampled at pixel centres on a `size * factor` grid. */
function exactMask(size: number, factor: number, inside: Inside): Uint8Array {
  const side = size * factor;
  const out = new Uint8Array(side * side);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) out[y * side + x] = inside((x + 0.5) / factor, (y + 0.5) / factor) ? 1 : 0;
  return out;
}

function tinyCase(name: string, size: number, upscale: number, inside: Inside): SyntheticCase {
  return { name, upscale, image: antialiased(size, inside), reference: exactMask(size, upscale, inside) };
}

const disc = (cx: number, cy: number, r: number): Inside => (x, y) => (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r;

/** Even-odd point-in-polygon over one or more rings. */
function polygon(rings: readonly (readonly [number, number])[][]): Inside {
  return (x, y) => {
    let inside = false;
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i]!; const [xj, yj] = ring[j]!;
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    return inside;
  };
}

function strokeSegment(x0: number, y0: number, x1: number, y1: number, half: number): Inside {
  const dx = x1 - x0; const dy = y1 - y0; const length2 = dx * dx + dy * dy;
  return (x, y) => {
    const t = Math.min(1, Math.max(0, ((x - x0) * dx + (y - y0) * dy) / length2));
    const px = x0 + t * dx - x; const py = y0 + t * dy - y;
    return px * px + py * py <= half * half;
  };
}

const TINY_HOME = [
  '................',
  '.......##.......',
  '......####......',
  '.....######.....',
  '....########....',
  '...##########...',
  '..############..',
  '...##########...',
  '...##########...',
  '...###....###...',
  '...###....###...',
  '...###....###...',
  '...###....###...',
  '...##########...',
  '................',
  '................',
];

/** Shapes are designed on a 96-unit canvas and sampled at SCALE pixels per unit (the 16 px icon excepted). */
const SCALE = 2;
const S = (value: number): number => value * SCALE;
const scaled = (inside: Inside): Inside => (x, y) => inside(x / SCALE, y / SCALE);
const sized = (width: number, height: number, inside: Inside, background = false): RgbaImage =>
  raster(S(width), S(height), scaled(inside), background);

export const SYNTHETIC_CASES: readonly SyntheticCase[] = [
  { name: 'square', upscale: 1, image: sized(64, 64, (x, y) => x > 16 && x < 48 && y > 16 && y < 48, true) },
  { name: 'circle', upscale: 1, image: sized(96, 96, disc(48, 48, 36)) },
  { name: 'ring', upscale: 1, image: sized(96, 96, (x, y) => disc(48, 48, 40)(x, y) && !disc(48, 48, 22)(x, y), true) },
  { name: 'letter-l', upscale: 1, image: sized(64, 64, polygon([[[16, 8], [28, 8], [28, 44], [50, 44], [50, 56], [16, 56]]])) },
  { name: 'letter-t', upscale: 1, image: sized(64, 64, polygon([[[8, 8], [56, 8], [56, 19], [38, 19], [38, 56], [26, 56], [26, 19], [8, 19]]]), true) },
  { name: 'letter-a', upscale: 1, image: sized(96, 96, polygon([
    [[40, 8], [56, 8], [88, 88], [72, 88], [64, 68], [32, 68], [24, 88], [8, 88]],
    [[48, 26], [37, 54], [59, 54]],
  ])) },
  { name: 'letter-c', upscale: 1, image: sized(96, 96, (x, y) => disc(48, 48, 38)(x, y) && !disc(48, 48, 24)(x, y) && !(x > 48 && Math.abs(y - 48) < (x - 48) * 0.6)) },
  { name: 'letter-s', upscale: 1, image: sized(96, 128, (x, y) => {
    const ring = (cy: number): boolean => disc(48, cy, 30)(x, y) && !disc(48, cy, 18)(x, y);
    return (ring(36) && !(x > 48 && y > 30 && y < 50)) || (ring(90) && !(x < 48 && y > 76 && y < 96));
  }, true) },
  // Butt-ended stroke 10 units wide (a rotated rectangle), and the same stroke with round caps (see ROUND_CAP_FLOOR).
  { name: 'diagonal-stroke', upscale: 1, image: sized(96, 96, polygon([[[10.5, 78.5], [78.5, 10.5], [85.5, 17.5], [17.5, 85.5]]])) },
  { name: 'diagonal-stroke-round', upscale: 1, image: sized(96, 96, strokeSegment(14, 82, 82, 14, 5)) },
  { name: 'tiny-icon-16', upscale: 8, resample: 'nearest', image: raster(16, 16, (x, y) => TINY_HOME[Math.floor(y)]![Math.floor(x)] === '#', true) },
  // Anti-aliased tiny icons (the smooth upscale default for inputs up to 64 px): 24 px, 24 px and 32 px, traced at the automatic 7x, 7x and 5x.
  tinyCase('aa-ring-24', 24, 7, (x, y) => disc(12, 12, 10)(x, y) && !disc(12, 12, 5.5)(x, y)),
  tinyCase('aa-stroke-24', 24, 7, polygon([[[2.4, 19.6], [19.6, 2.4], [21.6, 4.4], [4.4, 21.6]]])),
  tinyCase('aa-letter-a-32', 32, 5, polygon([
    [[40 / 3, 8 / 3], [56 / 3, 8 / 3], [88 / 3, 88 / 3], [72 / 3, 88 / 3], [64 / 3, 68 / 3], [32 / 3, 68 / 3], [24 / 3, 88 / 3], [8 / 3, 88 / 3]],
    [[16, 26 / 3], [37 / 3, 18], [59 / 3, 18]],
  ])),
];

/**
 * Quality floor per case: 0.98 IoU, except the round-capped stroke. A long straight side meeting a small round cap is a
 * smooth vertex, and the paper's cubic from the far edge midpoint bows inward along the side (ADR-030, known weaknesses).
 */
export const ROUND_CAP_FLOOR = 0.97;
export const AA_FLOOR = 0.95;
export const iouFloor = (name: string): number => (name === 'diagonal-stroke-round' ? ROUND_CAP_FLOOR : name.startsWith('aa-') ? AA_FLOOR : 0.98);

/** Binary mask of an image at `factor` times its size (nearest neighbour): foreground = opaque dark pixel. */
export function sourceMask(image: RgbaImage, factor: number): Uint8Array {
  const width = image.width * factor;
  const out = new Uint8Array(width * image.height * factor);
  for (let y = 0; y < image.height * factor; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (Math.floor(y / factor) * image.width + Math.floor(x / factor)) * 4;
      out[y * width + x] = image.data[offset + 3]! >= 128 && image.data[offset]! < 128 ? 1 : 0;
    }
  }
  return out;
}

/** Intersection over union of two equal-size binary masks. */
export function intersectionOverUnion(a: Uint8Array, b: Uint8Array): number {
  let both = 0; let either = 0;
  for (let index = 0; index < a.length; index++) { both += a[index]! & b[index]!; either += a[index]! | b[index]!; }
  return either === 0 ? 1 : both / either;
}

/** Foreground mask of rendered RGBA (coverage at least one half). */
export function renderedMask(pixels: Uint8Array): Uint8Array {
  const out = new Uint8Array(pixels.length / 4);
  for (let index = 0; index < out.length; index++) out[index] = pixels[index * 4 + 3]! >= 128 ? 1 : 0;
  return out;
}
