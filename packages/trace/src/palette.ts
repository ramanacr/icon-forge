// Palette fitting for colour tracing (ADR-030, T3): background detection, a 5-bit-per-channel histogram, median cut (Heckbert 1982) with the
// box of largest weighted variance split at its weighted median, a fixed number of k-means (Lloyd 1982) refinement steps, and for `auto` a
// merge of near-duplicate and tiny clusters. Distances are OKLab (Ottosson 2020). Every loop runs in index order with explicit tie-breaks
// (lowest index wins), so the same pixels always give the same palette whatever order a caller prepares or repeats its runs in.
import { hexOf, rgbDistance2, toOklab, type Rgb } from './color.js';
import type { RgbaImage } from './types.js';

/** Pixels with alpha below this are transparent: background, never a colour. */
export const ALPHA_CUTOFF = 128;
/** Most colours a palette may have. */
export const MAX_COLORS = 8;
/** Squared sRGB distance within which a pixel counts as "the background colour" (about 14 levels in total). */
const BACKGROUND_TOLERANCE2 = 192;
/** A flat pixel differs from each of its 4-neighbours by at most this many levels per channel. */
const FLAT_STEP = 12;
/** Flat (interior) pixels outweigh edge pixels, which are mostly anti-aliasing blends and say little about the true colours. */
const INTERIOR_WEIGHT = 16;
/** `auto` merges two clusters whose colours are closer than this in OKLab, and absorbs clusters lighter than this share of the weight. */
const AUTO_MERGE_DISTANCE = 0.06;
const AUTO_TINY_SHARE = 0.003;
const KMEANS_STEPS = 8;

export type Background =
  | { readonly kind: 'none' }
  | { readonly kind: 'transparent' }
  | { readonly kind: 'color'; readonly color: Rgb };

/**
 * The background, found from the one-pixel border: transparent when at least half the border is transparent, else the dominant opaque
 * border colour (a 4-bit-per-channel histogram, lowest bin on ties) when it holds at least 40% of the border, else none.
 */
export function detectBackground(image: RgbaImage): Background {
  const { width, height, data } = image;
  const bins = new Uint32Array(4096);
  const sums = new Float64Array(4096 * 3);
  let total = 0;
  let transparent = 0;
  const visit = (x: number, y: number): void => {
    const offset = (y * width + x) * 4;
    total++;
    if (data[offset + 3]! < ALPHA_CUTOFF) { transparent++; return; }
    const r = data[offset]!; const g = data[offset + 1]!; const b = data[offset + 2]!;
    const bin = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    bins[bin]!++;
    sums[bin * 3]! += r; sums[bin * 3 + 1]! += g; sums[bin * 3 + 2]! += b;
  };
  for (let x = 0; x < width; x++) { visit(x, 0); if (height > 1) visit(x, height - 1); }
  for (let y = 1; y < height - 1; y++) { visit(0, y); if (width > 1) visit(width - 1, y); }
  if (transparent * 2 >= total) return { kind: 'transparent' };
  let best = -1;
  for (let bin = 0; bin < 4096; bin++) if (bins[bin]! > 0 && (best < 0 || bins[bin]! > bins[best]!)) best = bin;
  if (best < 0 || bins[best]! * 5 < total * 2) return { kind: 'none' };
  const count = bins[best]!;
  const round = (sum: number): number => Math.floor((2 * sum + count) / (2 * count));
  return { kind: 'color', color: { r: round(sums[best * 3]!), g: round(sums[best * 3 + 1]!), b: round(sums[best * 3 + 2]!) } };
}

export interface PaletteFit {
  /** Fitted colours, sorted by their hex code. */
  readonly palette: Rgb[];
  readonly background: Background;
  /** The background colour whose pixels were left out of the fit and are dropped, or null (kept, transparent or absent). */
  readonly dropped: Rgb | null;
}

interface Entries {
  count: number;
  /** True when flat pixels were told apart from edge pixels (false for tiny or very thin pictures, where every pixel counts equally). */
  flatMode: boolean;
  weight: Float64Array;
  lab: Float64Array;
  interiorCount: Float64Array;
  interiorSum: Float64Array;
  edgeCount: Float64Array;
  edgeSum: Float64Array;
}

/** The 5-bit histogram of the pixels the palette is fitted to: opaque, and not the background colour that is being dropped. */
function histogram(image: RgbaImage, dropped: Rgb | null): Entries {
  const { width, height, data } = image;
  const n = width * height;
  const candidate = new Uint8Array(n);
  let candidates = 0;
  for (let index = 0, offset = 0; index < n; index++, offset += 4) {
    if (data[offset + 3]! < ALPHA_CUTOFF) continue;
    if (dropped && rgbDistance2(data[offset]!, data[offset + 1]!, data[offset + 2]!, dropped.r, dropped.g, dropped.b) <= BACKGROUND_TOLERANCE2) continue;
    candidate[index] = 1;
    candidates++;
  }
  const flat = new Uint8Array(n);
  let flats = 0;
  const same = (index: number, other: number): boolean => {
    if (!candidate[other]) return false;
    const a = index * 4; const b = other * 4;
    return Math.abs(data[a]! - data[b]!) <= FLAT_STEP && Math.abs(data[a + 1]! - data[b + 1]!) <= FLAT_STEP && Math.abs(data[a + 2]! - data[b + 2]!) <= FLAT_STEP;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = y * width + x;
    if (!candidate[index]) continue;
    if ((x > 0 && !same(index, index - 1)) || (x < width - 1 && !same(index, index + 1))
      || (y > 0 && !same(index, index - width)) || (y < height - 1 && !same(index, index + width))) continue;
    flat[index] = 1;
    flats++;
  }
  // Too few flat pixels (a tiny or very thin icon): every pixel counts equally.
  const useFlat = flats >= 8 && flats * 8 >= candidates;
  const iCount = new Float64Array(32768); const iSum = new Float64Array(32768 * 3);
  const eCount = new Float64Array(32768); const eSum = new Float64Array(32768 * 3);
  for (let index = 0, offset = 0; index < n; index++, offset += 4) {
    if (!candidate[index]) continue;
    const r = data[offset]!; const g = data[offset + 1]!; const b = data[offset + 2]!;
    const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const interior = !useFlat || flat[index] === 1;
    const count = interior ? iCount : eCount;
    const sum = interior ? iSum : eSum;
    count[bin]!++;
    sum[bin * 3]! += r; sum[bin * 3 + 1]! += g; sum[bin * 3 + 2]! += b;
  }
  const weightOfInterior = useFlat ? INTERIOR_WEIGHT : 1;
  const used: number[] = [];
  for (let bin = 0; bin < 32768; bin++) if (iCount[bin]! + eCount[bin]! > 0) used.push(bin);
  const entries: Entries = { count: used.length, flatMode: useFlat, weight: new Float64Array(used.length), lab: new Float64Array(used.length * 3),
    interiorCount: new Float64Array(used.length), interiorSum: new Float64Array(used.length * 3),
    edgeCount: new Float64Array(used.length), edgeSum: new Float64Array(used.length * 3) };
  used.forEach((bin, slot) => {
    entries.weight[slot] = iCount[bin]! * weightOfInterior + eCount[bin]!;
    entries.interiorCount[slot] = iCount[bin]!; entries.edgeCount[slot] = eCount[bin]!;
    for (let c = 0; c < 3; c++) { entries.interiorSum[slot * 3 + c] = iSum[bin * 3 + c]!; entries.edgeSum[slot * 3 + c] = eSum[bin * 3 + c]!; }
    const [r, g, b] = representative(entries, slot);
    toOklab(r, g, b, entries.lab, slot * 3);
  });
  return entries;
}

/** Rounded mean colour of one histogram entry: of its flat pixels when it has any, else of its edge pixels. */
function representative(entries: Entries, slot: number): [number, number, number] {
  const interior = entries.interiorCount[slot]! > 0;
  const count = interior ? entries.interiorCount[slot]! : entries.edgeCount[slot]!;
  const sum = interior ? entries.interiorSum : entries.edgeSum;
  const round = (value: number): number => Math.floor((2 * value + count) / (2 * count));
  return [round(sum[slot * 3]!), round(sum[slot * 3 + 1]!), round(sum[slot * 3 + 2]!)];
}

/** Colour of a cluster: the mean of the flat pixels of its entries when there are any, else of all of them (exact for flat art). */
function clusterColor(entries: Entries, members: readonly number[]): Rgb {
  let interior = 0;
  for (const slot of members) interior += entries.interiorCount[slot]!;
  const useInterior = interior > 0;
  let count = 0; let r = 0; let g = 0; let b = 0;
  for (const slot of members) {
    const c = useInterior ? entries.interiorCount[slot]! : entries.edgeCount[slot]!;
    const s = useInterior ? entries.interiorSum : entries.edgeSum;
    count += c; r += s[slot * 3]!; g += s[slot * 3 + 1]!; b += s[slot * 3 + 2]!;
  }
  const round = (value: number): number => Math.floor((2 * value + count) / (2 * count));
  return { r: round(r), g: round(g), b: round(b) };
}

const dist2 = (a: Float64Array, ai: number, b: Float64Array, bi: number): number => {
  const dl = a[ai]! - b[bi]!; const da = a[ai + 1]! - b[bi + 1]!; const db = a[ai + 2]! - b[bi + 2]!;
  return dl * dl + da * da + db * db;
};

function weightedMean(entries: Entries, members: readonly number[], out: Float64Array, at: number): number {
  let w = 0; let l = 0; let a = 0; let b = 0;
  for (const slot of members) {
    const weight = entries.weight[slot]!;
    w += weight; l += weight * entries.lab[slot * 3]!; a += weight * entries.lab[slot * 3 + 1]!; b += weight * entries.lab[slot * 3 + 2]!;
  }
  out[at] = l / w; out[at + 1] = a / w; out[at + 2] = b / w;
  return w;
}

/** Median cut: repeatedly split the box with the largest weighted variance along its widest axis at the weighted median. */
function medianCut(entries: Entries, target: number): number[][] {
  const all: number[] = [];
  for (let slot = 0; slot < entries.count; slot++) all.push(slot);
  const boxes: number[][] = [all];
  const mean = new Float64Array(3);
  const scatter = (members: readonly number[]): { sse: number; axis: number } => {
    weightedMean(entries, members, mean, 0);
    const variance = [0, 0, 0];
    for (const slot of members) for (let c = 0; c < 3; c++) {
      const d = entries.lab[slot * 3 + c]! - mean[c]!;
      variance[c]! += entries.weight[slot]! * d * d;
    }
    let axis = 0;
    if (variance[1]! > variance[axis]!) axis = 1;
    if (variance[2]! > variance[axis]!) axis = 2;
    return { sse: variance[0]! + variance[1]! + variance[2]!, axis };
  };
  while (boxes.length < target) {
    let pick = -1; let pickScore = 1e-12; let pickAxis = 0;
    for (let index = 0; index < boxes.length; index++) {
      if (boxes[index]!.length < 2) continue;
      const { sse, axis } = scatter(boxes[index]!);
      if (sse > pickScore) { pick = index; pickScore = sse; pickAxis = axis; }
    }
    if (pick < 0) break;
    const members = [...boxes[pick]!].sort((p, q) => (entries.lab[p * 3 + pickAxis]! - entries.lab[q * 3 + pickAxis]!) || (p - q));
    let total = 0;
    for (const slot of members) total += entries.weight[slot]!;
    let running = 0; let cut = 0;
    for (; cut < members.length - 2; cut++) { running += entries.weight[members[cut]!]!; if (running * 2 >= total) break; }
    boxes[pick] = members.slice(0, cut + 1);
    boxes.push(members.slice(cut + 1));
  }
  return boxes;
}

/** Lloyd's iteration on the histogram entries, starting from the box means; ties go to the lowest cluster, empty clusters keep their centre. */
function refine(entries: Entries, boxes: readonly number[][]): number[][] {
  const k = boxes.length;
  const centre = new Float64Array(k * 3);
  boxes.forEach((members, index) => weightedMean(entries, members, centre, index * 3));
  const owner = new Int32Array(entries.count).fill(-1);
  for (let step = 0; step < KMEANS_STEPS; step++) {
    let moved = false;
    for (let slot = 0; slot < entries.count; slot++) {
      let best = 0; let bestDistance = Infinity;
      for (let c = 0; c < k; c++) {
        const distance = dist2(entries.lab, slot * 3, centre, c * 3);
        if (distance < bestDistance) { bestDistance = distance; best = c; }
      }
      if (owner[slot] !== best) { owner[slot] = best; moved = true; }
    }
    if (!moved) break;
    const groups = groupBy(owner, k);
    groups.forEach((members, c) => { if (members.length > 0) weightedMean(entries, members, centre, c * 3); });
  }
  return groupBy(owner, k).filter(members => members.length > 0);
}

function groupBy(owner: Int32Array, k: number): number[][] {
  const groups: number[][] = Array.from({ length: k }, () => []);
  for (let slot = 0; slot < owner.length; slot++) groups[owner[slot]!]!.push(slot);
  return groups;
}

/** `auto`: absorb tiny clusters and merge clusters whose colours are nearly the same, one merge at a time (smallest, then closest first). */
function autoMerge(entries: Entries, clusters: number[][]): number[][] {
  const weightOf = (members: readonly number[]): number => { let w = 0; for (const slot of members) w += entries.weight[slot]!; return w; };
  let total = 0;
  for (const members of clusters) total += weightOf(members);
  const labs = (members: readonly number[]): Float64Array => {
    const colour = clusterColor(entries, members);
    const out = new Float64Array(3);
    toOklab(colour.r, colour.g, colour.b, out, 0);
    return out;
  };
  const merge = (into: number, from: number): void => {
    clusters[into] = [...clusters[into]!, ...clusters[from]!].sort((p, q) => p - q);
    clusters.splice(from, 1);
  };
  for (;;) {
    if (clusters.length < 2) break;
    const colours = clusters.map(labs);
    let tiny = -1; let tinyWeight = total * AUTO_TINY_SHARE;
    clusters.forEach((members, index) => { const w = weightOf(members); if (w < tinyWeight) { tiny = index; tinyWeight = w; } });
    if (tiny >= 0) {
      let nearest = -1; let nearestDistance = Infinity;
      for (let other = 0; other < clusters.length; other++) {
        if (other === tiny) continue;
        const distance = dist2(colours[tiny]!, 0, colours[other]!, 0);
        if (distance < nearestDistance) { nearestDistance = distance; nearest = other; }
      }
      if (nearest < tiny) merge(nearest, tiny); else merge(tiny, nearest);
      continue;
    }
    let first = -1; let second = -1; let closest = AUTO_MERGE_DISTANCE * AUTO_MERGE_DISTANCE;
    for (let i = 0; i < clusters.length; i++) for (let j = i + 1; j < clusters.length; j++) {
      const distance = dist2(colours[i]!, 0, colours[j]!, 0);
      if (distance < closest) { closest = distance; first = i; second = j; }
    }
    if (first < 0) break;
    merge(first, second);
  }
  return clusters;
}

/** A colour this close (squared sRGB distance) to the line between two other colours may be nothing but an anti-aliasing blend of them. */
const BLEND_TOLERANCE2 = 576;

/**
 * Drop clusters that are only anti-aliasing blends: colours made almost entirely of edge pixels (flat pixels are fewer than half the edge
 * pixels) that lie on the line between two other palette colours (or one colour and the dropped background). A thin line of a true colour
 * has edge pixels only too, but its colour is not between two others, so it stays. Lightest cluster first, one at a time.
 */
function dropBlends(entries: Entries, clusters: number[][], dropped: Rgb | null): number[][] {
  if (!entries.flatMode) return clusters;
  const result = [...clusters];
  for (;;) {
    if (result.length < 2 && !(result.length === 1 && dropped)) return result;
    const colours = result.map(members => clusterColor(entries, members));
    const weights = result.map(members => { let w = 0; for (const slot of members) w += entries.weight[slot]!; return w; });
    let victim = -1;
    for (let index = 0; index < result.length; index++) {
      if (victim >= 0 && weights[index]! >= weights[victim]!) continue;
      let flat = 0; let edge = 0;
      for (const slot of result[index]!) { flat += entries.interiorCount[slot]!; edge += entries.edgeCount[slot]!; }
      if (flat * 2 >= edge) continue;
      const ends: Rgb[] = colours.filter((_, other) => other !== index);
      if (dropped) ends.push(dropped);
      const c = colours[index]!;
      let blend = false;
      for (let p = 0; p < ends.length && !blend; p++) for (let q = p + 1; q < ends.length && !blend; q++) {
        const a = ends[p]!; const b = ends[q]!;
        const abr = b.r - a.r; const abg = b.g - a.g; const abb = b.b - a.b;
        const length2 = abr * abr + abg * abg + abb * abb;
        if (length2 === 0) continue;
        const t = ((c.r - a.r) * abr + (c.g - a.g) * abg + (c.b - a.b) * abb) / length2;
        if (t < 0.03 || t > 0.97) continue;
        if (rgbDistance2(c.r, c.g, c.b, a.r + t * abr, a.g + t * abg, a.b + t * abb) <= BLEND_TOLERANCE2) blend = true;
      }
      if (blend) victim = index;
    }
    if (victim < 0) return result;
    result.splice(victim, 1);
  }
}

/** The `n` colours asked for: merge the two clusters whose colours are closest in OKLab (lowest pair on ties) until `n` are left. */
function mergeDown(entries: Entries, clusters: number[][], n: number): number[][] {
  const result = [...clusters];
  while (result.length > n) {
    const colours = result.map(members => {
      const colour = clusterColor(entries, members);
      const out = new Float64Array(3);
      toOklab(colour.r, colour.g, colour.b, out, 0);
      return out;
    });
    let first = 0; let second = 1; let closest = Infinity;
    for (let i = 0; i < result.length; i++) for (let j = i + 1; j < result.length; j++) {
      const distance = dist2(colours[i]!, 0, colours[j]!, 0);
      if (distance < closest) { closest = distance; first = i; second = j; }
    }
    result[first] = [...result[first]!, ...result[second]!].sort((p, q) => p - q);
    result.splice(second, 1);
  }
  return result;
}

/** Boxes cut beyond the number of colours asked for: the extra ones soak up anti-aliasing blends, which are then dropped. */
const EXTRA_BOXES = 4;

/**
 * Fit a palette of at most `colors` colours (2..8), or as many as the picture supports up to eight for `'auto'`. The background (see
 * `detectBackground`) is left out of the fit when it is a colour and `keepBackground` is false; transparent pixels never take part.
 * Returns no colours when nothing opaque is left.
 */
export function fitPalette(image: RgbaImage, colors: number | 'auto', keepBackground: boolean): PaletteFit {
  const background = detectBackground(image);
  const dropped = background.kind === 'color' && !keepBackground ? background.color : null;
  const entries = histogram(image, dropped);
  if (entries.count === 0) return { palette: [], background, dropped };
  const target = Math.min(colors === 'auto' ? MAX_COLORS : colors + EXTRA_BOXES, entries.count);
  let clusters = dropBlends(entries, refine(entries, medianCut(entries, target)), dropped);
  clusters = colors === 'auto' ? autoMerge(entries, clusters) : mergeDown(entries, clusters, colors);
  const palette = clusters.map(members => clusterColor(entries, members));
  // Two clusters can end up with the same rounded colour (nearly equal centres): keep one of them.
  const unique: Rgb[] = [];
  for (const colour of palette.sort((p, q) => (hexOf(p) < hexOf(q) ? -1 : hexOf(p) > hexOf(q) ? 1 : 0))) {
    if (unique.length === 0 || hexOf(unique[unique.length - 1]!) !== hexOf(colour)) unique.push(colour);
  }
  return { palette: unique, background, dropped };
}
