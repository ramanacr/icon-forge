// Stage 1, preprocessing (not part of the paper, which starts from a black-and-white bitmap): RGBA to a binary mask.
import type { RgbaImage } from './types.js';

/** Binary image, row-major, 1 = foreground ("black" in the paper), 0 = background. */
export interface BinaryMask {
  readonly width: number;
  readonly height: number;
  readonly bits: Uint8Array;
}

/** Largest traced mask (after upscaling), in pixels. Keeps memory and time bounded for any caller. */
export const MAX_TRACE_PIXELS = 4096 * 4096;

export function assertImage(image: RgbaImage): void {
  const { width, height, data } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new TypeError('trace.image-invalid: size');
  if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) throw new TypeError('trace.image-invalid: data');
  if (data.length !== width * height * 4) throw new TypeError('trace.image-invalid: length');
  if (width * height > MAX_TRACE_PIXELS) throw new TypeError('trace.image-invalid: too large');
}

/**
 * Per-pixel luminance 0..255 after compositing over white, so transparent pixels count as background. Integer arithmetic only:
 * Rec. 601 weights in thousandths, alpha blend, then round half up.
 */
export function luminanceOverWhite(image: RgbaImage): Uint8Array {
  const { width, height, data } = image;
  const out = new Uint8Array(width * height);
  for (let index = 0, offset = 0; index < out.length; index++, offset += 4) {
    const weighted = 299 * data[offset]! + 587 * data[offset + 1]! + 114 * data[offset + 2]!; // 0..255000
    const alpha = data[offset + 3]!;
    const blended = weighted * alpha + 255000 * (255 - alpha); // 0..65025000, exact in doubles
    out[index] = Math.floor((blended + 127500) / 255000);
  }
  return out;
}

export function histogram(levels: Uint8Array): Float64Array {
  const counts = new Float64Array(256);
  for (let index = 0; index < levels.length; index++) counts[levels[index]!]! += 1;
  return counts;
}

/**
 * Otsu's threshold: the level t maximising the between-class variance of {<= t} and {> t}. Ties go to the lowest level, and a
 * histogram with a single populated level returns 127, so the choice is reproducible everywhere.
 */
export function otsuLevel(counts: Float64Array): number {
  let total = 0;
  let totalSum = 0;
  for (let level = 0; level < 256; level++) { total += counts[level]!; totalSum += level * counts[level]!; }
  let best = -1;
  let bestScore = -1;
  let lowCount = 0;
  let lowSum = 0;
  for (let level = 0; level < 255; level++) {
    lowCount += counts[level]!;
    lowSum += level * counts[level]!;
    const highCount = total - lowCount;
    if (lowCount === 0 || highCount === 0) continue;
    const highSum = totalSum - lowSum;
    // Between-class variance times total^2: (lowSum*highCount - highSum*lowCount)^2 / (lowCount*highCount).
    const spread = lowSum * highCount - highSum * lowCount;
    const score = (spread / lowCount) * (spread / highCount);
    if (score > bestScore) { bestScore = score; best = level; }
  }
  return best < 0 ? 127 : best;
}

/** Threshold (and optionally invert) an RGBA image. Returns the mask and the level used. */
export function thresholdImage(image: RgbaImage, threshold: number | 'otsu', invert: boolean): { mask: BinaryMask; level: number } {
  assertImage(image);
  const levels = luminanceOverWhite(image);
  const level = threshold === 'otsu' ? otsuLevel(histogram(levels)) : threshold;
  const bits = new Uint8Array(levels.length);
  const on = invert ? 0 : 1;
  for (let index = 0; index < levels.length; index++) bits[index] = levels[index]! <= level ? on : 1 - on;
  return { mask: { width: image.width, height: image.height, bits }, level };
}

/** Nearest-neighbour integer upscale of a mask. */
export function upscaleMask(mask: BinaryMask, factor: number): BinaryMask {
  if (factor === 1) return mask;
  const width = mask.width * factor;
  const height = mask.height * factor;
  if (width * height > MAX_TRACE_PIXELS) throw new TypeError('trace.image-invalid: too large');
  const bits = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const sourceRow = Math.floor(y / factor) * mask.width;
    const row = y * width;
    for (let x = 0; x < width; x++) bits[row + x] = mask.bits[sourceRow + Math.floor(x / factor)]!;
  }
  return { width, height, bits };
}
