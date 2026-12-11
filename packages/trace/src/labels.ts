// Per-pixel colour labels for colour tracing (ADR-030, T3): every opaque pixel is a palette colour or a blend of two (anti-aliasing),
// removal of tiny regions, and the order the layers are drawn in. Own design from textbook pieces (nearest colour, projection on a line
// segment, connected-component labelling).
import { hexOf, rgbDistance2, type Rgb } from './color.js';
import { ALPHA_CUTOFF } from './palette.js';
import type { RgbaImage } from './types.js';

/** Per pixel: the two palette entries it is a blend of and the share of the first (0..255), see `classifyPixels`. */
export interface PixelBlend {
  /** Label of the dominant entry: the palette index, or `colors.length` for background (transparent or the dropped colour). */
  readonly labels: Uint8Array;
  readonly first: Uint8Array;
  readonly second: Uint8Array;
  /** Share of `first`, 0..255 (255 for a pixel that is a plain colour). A label is `first` when this is at least 128, else `second`. */
  readonly share: Uint8Array;
}

/** A pixel this close (squared sRGB distance, 4 levels) to a palette colour is simply that colour. */
const SNAP2 = 16;
const CACHE_LIMIT = 65536;

/**
 * Classify every pixel. A pixel is either a palette colour or an anti-aliasing blend of two of them (or of one and the dropped background
 * colour): among all pairs the one whose line passes closest to the pixel is taken, with the share found by orthogonal projection, and
 * the pixel belongs to the larger share (ties: the lower index). A blend is only preferred when it explains the colour at least twice as
 * tightly as the nearest single colour; otherwise the pixel takes the nearest colour. Transparent pixels, and pixels nearer to the dropped
 * background than to every palette colour, are background. Distinct colours are classified once (up to 65536 of them, then each new
 * colour takes the nearest single colour only, which keeps photographs fast and the result deterministic).
 */
export function classifyPixels(image: RgbaImage, palette: readonly Rgb[], dropped: Rgb | null): PixelBlend {
  const { width, height, data } = image;
  const none = palette.length;
  const colours: Rgb[] = dropped ? [...palette, dropped] : [...palette];
  const n = width * height;
  const out: PixelBlend = { labels: new Uint8Array(n), first: new Uint8Array(n), second: new Uint8Array(n), share: new Uint8Array(n) };
  const cache = new Map<number, number>();
  let lastKey = -1; let lastValue = 0;
  const solve = (r: number, g: number, b: number, pairs: boolean): number => {
    let single = -1; let singleDistance = Infinity;
    for (let c = 0; c < colours.length; c++) {
      const distance = rgbDistance2(r, g, b, colours[c]!.r, colours[c]!.g, colours[c]!.b);
      if (distance < singleDistance) { singleDistance = distance; single = c; }
    }
    let first = single; let second = single; let share = 255;
    if (pairs && singleDistance > SNAP2) {
      let pairResidual = Infinity;
      for (let p = 0; p < colours.length; p++) for (let q = p + 1; q < colours.length; q++) {
        const a = colours[p]!; const bq = colours[q]!;
        const abr = bq.r - a.r; const abg = bq.g - a.g; const abb = bq.b - a.b;
        const length2 = abr * abr + abg * abg + abb * abb;
        if (length2 === 0) continue;
        let t = ((bq.r - r) * abr + (bq.g - g) * abg + (bq.b - b) * abb) / length2; // share of p: 1 at p, 0 at q
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const residual = rgbDistance2(r, g, b, bq.r - t * abr, bq.g - t * abg, bq.b - t * abb);
        if (residual < pairResidual) { pairResidual = residual; first = p; second = q; share = Math.round(t * 255); }
      }
      if (pairResidual * 4 > singleDistance) { first = single; second = single; share = 255; }
    }
    return (first << 12) | (second << 8) | share;
  };
  for (let index = 0, offset = 0; index < n; index++, offset += 4) {
    if (data[offset + 3]! < ALPHA_CUTOFF) { out.labels[index] = none; out.first[index] = none; out.second[index] = none; out.share[index] = 255; continue; }
    const r = data[offset]!; const g = data[offset + 1]!; const b = data[offset + 2]!;
    const key = (r << 16) | (g << 8) | b;
    let value: number;
    if (key === lastKey) value = lastValue;
    else {
      const cached = cache.get(key);
      if (cached !== undefined) value = cached;
      else { value = solve(r, g, b, cache.size < CACHE_LIMIT); if (cache.size < CACHE_LIMIT) cache.set(key, value); }
    }
    lastKey = key; lastValue = value;
    const first = value >> 12; const second = (value >> 8) & 15; const share = value & 255;
    out.first[index] = first; out.second[index] = second; out.share[index] = share;
    out.labels[index] = share >= 128 ? first : second;
  }
  return out;
}

/**
 * Relabel every 8-connected region of one label that has fewer than `minArea` pixels with the label it borders most (ties: lowest
 * label), tiny background regions included, so a speck never leaves a gap; a relabelled pixel becomes a plain pixel of its new colour. Regions are visited in raster order of their first pixel
 * and each change is seen by the later ones.
 */
export function removeSmallRegions(blend: PixelBlend, width: number, height: number, minArea: number): void {
  if (!(minArea > 1)) return;
  const { labels } = blend;
  const seen = new Uint8Array(labels.length);
  const stack = new Int32Array(labels.length);
  let highest = 0;
  for (let index = 0; index < labels.length; index++) if (labels[index]! > highest) highest = labels[index]!;
  const votes = new Int32Array(highest + 1);
  const members: number[] = [];
  for (let start = 0; start < labels.length; start++) {
    if (seen[start]) continue;
    const label = labels[start]!;
    members.length = 0;
    let top = 0;
    stack[top++] = start; seen[start] = 1;
    while (top > 0) {
      const index = stack[--top]!;
      members.push(index);
      const x = index % width; const y = (index - x) / width;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx; const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (seen[next] || labels[next] !== label) continue;
        seen[next] = 1; stack[top++] = next;
      }
    }
    if (members.length >= minArea) continue;
    votes.fill(0);
    let any = false;
    for (const index of members) {
      const x = index % width; const y = (index - x) / width;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx; const ny = y + dy;
        if ((dx === 0 && dy === 0) || nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const other = labels[ny * width + nx]!;
        if (other !== label) { votes[other]!++; any = true; }
      }
    }
    if (!any) continue;
    let best = -1;
    for (let candidate = 0; candidate <= highest; candidate++) if (votes[candidate]! > 0 && (best < 0 || votes[candidate]! > votes[best]!)) best = candidate;
    for (const index of members) { labels[index] = best; blend.first[index] = best; blend.second[index] = best; blend.share[index] = 255; }
  }
}

export interface LayerOrder {
  /** Palette indices, bottom layer first. Colours with no pixel left are not listed. */
  readonly order: number[];
  readonly colors: Rgb[];
  /** Source pixels per layer, in layer order. */
  readonly areas: number[];
  /** Per pixel, in layer ranks (position in `order`; `order.length` is background): dominant layer and the blend the pixel is made of. */
  readonly ranks: Uint8Array;
  readonly first: Uint8Array;
  readonly second: Uint8Array;
  readonly share: Uint8Array;
}

/**
 * Draw order: the largest area at the bottom, ties broken by hex code (ascending), so the bottom layer is the simplest and widest shape
 * and the small details sit on top. Stacked layering needs no particular order for correctness (each layer is repainted by the ones
 * above it); the order only decides which shapes overlap.
 */
export function orderLayers(blend: PixelBlend, palette: readonly Rgb[]): LayerOrder {
  const { labels } = blend;
  const counts = new Array<number>(palette.length).fill(0);
  for (let index = 0; index < labels.length; index++) { const label = labels[index]!; if (label < palette.length) counts[label]!++; }
  const order: number[] = [];
  for (let c = 0; c < palette.length; c++) if (counts[c]! > 0) order.push(c);
  order.sort((p, q) => (counts[q]! - counts[p]!) || (hexOf(palette[p]!) < hexOf(palette[q]!) ? -1 : 1));
  const rank = new Uint8Array(16).fill(order.length);
  order.forEach((c, position) => { rank[c] = position; });
  const map = (source: Uint8Array): Uint8Array => { const out = new Uint8Array(source.length); for (let index = 0; index < out.length; index++) out[index] = rank[source[index]!]!; return out; };
  // The share belongs to `first`; ranks can reorder a pair, which does not matter for coverage (it only sums shares per side).
  return { order, colors: order.map(c => palette[c]!), areas: order.map(c => counts[c]!), ranks: map(labels),
    first: map(blend.first), second: map(blend.second), share: blend.share };
}
