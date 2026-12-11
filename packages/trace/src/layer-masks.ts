// Binary masks of the colour layers (ADR-030, T3). For a source traced at 1x (or with nearest-neighbour upscaling) a layer's mask is read
// straight from the per-pixel layer ranks. For the smooth upscale of tiny icons, each layer (or union of layers) gets a coverage field
// first: every pixel is a blend of two palette colours (see labels.ts), so the share of a layer in a pixel is known, and a 50% anti-aliased
// pixel sits right on the cut. The fields are interpolated like the mono luminance (Catmull-Rom, see mask.ts) and cut at one half.
import { cubicTaps, upscaleMask, type BinaryMask } from './mask.js';
import type { Layering, RgbaImage } from './types.js';

export interface LayerSource {
  readonly image: RgbaImage;
  /** Number of layers, bottom first (palette entries, excluded ones too). */
  readonly layers: number;
  /** Which layers are traced; the others behave like background. */
  readonly visible: readonly boolean[];
  /** Per pixel: dominant layer rank (`layers` for background), and the blend (ranks of both parts, share of `first` 0..255). */
  readonly ranks: Uint8Array;
  readonly first: Uint8Array;
  readonly second: Uint8Array;
  readonly share: Uint8Array;
}

/** Interpolate a 0..255 field to `factor` times its size (separable cubic convolution, border replicated). */
function interpolate(field: Uint8Array, width: number, height: number, factor: number): Float32Array {
  const outWidth = width * factor; const outHeight = height * factor;
  const across = cubicTaps(width, factor);
  const down = cubicTaps(height, factor);
  const wide = new Float64Array(height * outWidth);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < outWidth; x++) {
      const at = x * 4;
      wide[y * outWidth + x] = field[row + across.index[at]!]! * across.weight[at]! + field[row + across.index[at + 1]!]! * across.weight[at + 1]!
        + field[row + across.index[at + 2]!]! * across.weight[at + 2]! + field[row + across.index[at + 3]!]! * across.weight[at + 3]!;
    }
  }
  const out = new Float32Array(outWidth * outHeight);
  for (let y = 0; y < outHeight; y++) {
    const at = y * 4;
    const r0 = down.index[at]! * outWidth; const r1 = down.index[at + 1]! * outWidth;
    const r2 = down.index[at + 2]! * outWidth; const r3 = down.index[at + 3]! * outWidth;
    const w0 = down.weight[at]!; const w1 = down.weight[at + 1]!; const w2 = down.weight[at + 2]!; const w3 = down.weight[at + 3]!;
    for (let x = 0; x < outWidth; x++) out[y * outWidth + x] = wide[r0 + x]! * w0 + wide[r1 + x]! * w1 + wide[r2 + x]! * w2 + wide[r3 + x]! * w3;
  }
  return out;
}

/**
 * Coverage field (0..255) of the set of layers `inside(rank)`: the blend shares of the pixel that fall on those layers, times alpha, so
 * a half-transparent edge pixel is half covered and a pixel under the opacity cut-off never reaches one half.
 */
function coverage(source: LayerSource, inside: (rank: number) => boolean): Uint8Array {
  const { image, first, second, share } = source;
  const n = image.width * image.height;
  const out = new Uint8Array(n);
  for (let index = 0; index < n; index++) {
    const t = share[index]!;
    const part = (inside(first[index]!) ? t : 0) + (inside(second[index]!) ? 255 - t : 0);
    out[index] = Math.round((image.data[index * 4 + 3]! * part) / 255);
  }
  return out;
}

const CUT = 127.5;

/**
 * Calls `visit(index, mask)` once per layer with the mask to trace, `factor` times the source size (any order; the caller stores the
 * result by index). Stacked: layer k covers every layer from k up; cutout: only layer k, and where upscaled fields compete each traced pixel
 * goes to exactly one layer.
 */
export function forEachLayerMask(source: LayerSource, layering: Layering, factor: number, smooth: boolean,
  visit: (index: number, mask: BinaryMask) => void): void {
  const { image, ranks, layers, visible } = source;
  const shown = (rank: number): boolean => rank < layers && visible[rank] === true;
  const { width, height } = image;
  if (factor === 1 || !smooth) {
    for (let k = 0; k < layers; k++) {
      if (!shown(k)) continue;
      const bits = new Uint8Array(ranks.length);
      if (layering === 'stacked') for (let index = 0; index < bits.length; index++) bits[index] = ranks[index]! >= k && shown(ranks[index]!) ? 1 : 0;
      else for (let index = 0; index < bits.length; index++) bits[index] = ranks[index] === k ? 1 : 0;
      visit(k, upscaleMask({ width, height, bits }, factor));
    }
    return;
  }
  const outWidth = width * factor; const outHeight = height * factor;
  if (layering === 'stacked') {
    // Top layer first, each mask joined with the one above, so the masks nest and no gap can open between two colours.
    let above: Uint8Array | null = null;
    for (let k = layers - 1; k >= 0; k--) {
      if (!shown(k)) continue;
      const field = interpolate(coverage(source, rank => rank >= k && shown(rank)), width, height, factor);
      const bits = new Uint8Array(outWidth * outHeight);
      for (let index = 0; index < bits.length; index++) bits[index] = field[index]! >= CUT || (above !== null && above[index] === 1) ? 1 : 0;
      visit(k, { width: outWidth, height: outHeight, bits });
      above = bits;
    }
    return;
  }
  // Cutout: the layer with the strongest interpolated coverage owns the pixel (lowest rank on ties), provided it reaches one half.
  const best = new Float32Array(outWidth * outHeight).fill(CUT);
  const owner = new Uint8Array(outWidth * outHeight).fill(layers);
  for (let k = 0; k < layers; k++) {
    if (!shown(k)) continue;
    const field = interpolate(coverage(source, rank => rank === k), width, height, factor);
    for (let index = 0; index < field.length; index++) if (field[index]! >= best[index]! && (owner[index] === layers || field[index]! > best[index]!)) { best[index] = field[index]!; owner[index] = k; }
  }
  for (let k = 0; k < layers; k++) {
    if (!shown(k)) continue;
    const bits = new Uint8Array(owner.length);
    for (let index = 0; index < bits.length; index++) bits[index] = owner[index] === k ? 1 : 0;
    visit(k, { width: outWidth, height: outHeight, bits });
  }
}
