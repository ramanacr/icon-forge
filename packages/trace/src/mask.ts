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

/** Longest side (source pixels) up to which `upscale: 'auto'` enlarges the input. */
export const AUTO_UPSCALE_MAX_SIDE = 64;
/** Side length (traced pixels) `upscale: 'auto'` aims for. */
export const AUTO_UPSCALE_TARGET = 160;

/**
 * The integer factor `upscale: 'auto'` resolves to: 1 for inputs whose longest side exceeds 64 pixels, otherwise the smallest factor
 * (at most 16) that brings the longest side to 160 or more, so 16 px gives 10, 24 px gives 7, 32 px gives 5, 48 px gives 4 and 64 px gives 3. (The target
 * is a measured compromise: a larger factor keeps more detail but gives the polygon stage more, noisier vertices and a longer curve list.)
 */
export function autoUpscaleFactor(width: number, height: number): number {
  const side = Math.max(width, height);
  if (side > AUTO_UPSCALE_MAX_SIDE) return 1;
  return Math.min(16, Math.ceil(AUTO_UPSCALE_TARGET / side));
}

/**
 * Catmull-Rom weights (a cubic convolution kernel with a = -1/2) for the four samples around a fractional position t in [0, 1).
 * Only + - * / are used, so the result is identical in every engine. The weights always sum to one.
 */
function cubicWeights(t: number, out: Float64Array, at: number): void {
  out[at] = (((2 - t) * t - 1) * t) / 2;
  out[at + 1] = ((3 * t - 5) * t * t + 2) / 2;
  out[at + 2] = (((4 - 3 * t) * t + 1) * t) / 2;
  out[at + 3] = ((t - 1) * t * t) / 2;
}

/** Per destination sample: the four clamped source indices and weights. Pixel centres map as (x + 1/2) / factor - 1/2, in exact integer steps. */
export function cubicTaps(sourceSize: number, factor: number): { index: Int32Array; weight: Float64Array } {
  const size = sourceSize * factor;
  const index = new Int32Array(size * 4);
  const weight = new Float64Array(size * 4);
  const denominator = 2 * factor;
  for (let x = 0; x < size; x++) {
    const numerator = 2 * x + 1 - factor; // source position times 2 * factor
    const base = Math.floor(numerator / denominator);
    cubicWeights((numerator - base * denominator) / denominator, weight, x * 4);
    for (let tap = 0; tap < 4; tap++) {
      const source = base - 1 + tap;
      index[x * 4 + tap] = source < 0 ? 0 : source >= sourceSize ? sourceSize - 1 : source;
    }
  }
  return { index, weight };
}

/**
 * Smooth upscale for tiny inputs: the anti-aliased luminance (0..255, one byte per source pixel) is interpolated with a separable
 * Catmull-Rom cubic to `factor` times the size and only then thresholded. A pixel is foreground when its interpolated level is at or
 * below `level + 1/2`, the continuous version of the integer rule `luminance <= level`, so factor 1 would reproduce the plain mask. The
 * iso-contour of the interpolated field follows the shape the anti-aliasing described instead of the pixel staircase. Border pixels are
 * extended by repetition. Deterministic: no transcendental functions, and every sum runs in index order.
 */
export function smoothUpscaleMask(levels: Uint8Array, width: number, height: number, factor: number, level: number, invert: boolean): BinaryMask {
  const outWidth = width * factor;
  const outHeight = height * factor;
  if (outWidth * outHeight > MAX_TRACE_PIXELS) throw new TypeError('trace.image-invalid: too large');
  const across = cubicTaps(width, factor);
  const down = cubicTaps(height, factor);
  const wide = new Float64Array(height * outWidth);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < outWidth; x++) {
      const at = x * 4;
      wide[y * outWidth + x] = levels[row + across.index[at]!]! * across.weight[at]! + levels[row + across.index[at + 1]!]! * across.weight[at + 1]!
        + levels[row + across.index[at + 2]!]! * across.weight[at + 2]! + levels[row + across.index[at + 3]!]! * across.weight[at + 3]!;
    }
  }
  const bits = new Uint8Array(outWidth * outHeight);
  const cut = level + 0.5;
  const on = invert ? 0 : 1;
  for (let y = 0; y < outHeight; y++) {
    const at = y * 4;
    const r0 = down.index[at]! * outWidth; const r1 = down.index[at + 1]! * outWidth;
    const r2 = down.index[at + 2]! * outWidth; const r3 = down.index[at + 3]! * outWidth;
    const w0 = down.weight[at]!; const w1 = down.weight[at + 1]!; const w2 = down.weight[at + 2]!; const w3 = down.weight[at + 3]!;
    for (let x = 0; x < outWidth; x++) {
      const value = wide[r0 + x]! * w0 + wide[r1 + x]! * w1 + wide[r2 + x]! * w2 + wide[r3 + x]! * w3;
      bits[y * outWidth + x] = value <= cut ? on : 1 - on;
    }
  }
  return { width: outWidth, height: outHeight, bits };
}

/**
 * Stage 1 in full: luminance, threshold level (Otsu on the source pixels) and the mask at `factor` times the size, by interpolating the
 * luminance (`resample: 'smooth'`) or repeating mask pixels (`'nearest'`). Factor 1 never resamples.
 */
export function prepareMask(image: RgbaImage, threshold: number | 'otsu', invert: boolean, factor: number,
  resample: 'smooth' | 'nearest'): { mask: BinaryMask; level: number } {
  if (factor === 1 || resample === 'nearest') {
    const { mask, level } = thresholdImage(image, threshold, invert);
    return { mask: upscaleMask(mask, factor), level };
  }
  assertImage(image);
  const levels = luminanceOverWhite(image);
  const level = threshold === 'otsu' ? otsuLevel(histogram(levels)) : threshold;
  return { mask: smoothUpscaleMask(levels, image.width, image.height, factor, level, invert), level };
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
