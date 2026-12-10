// Stage 2, path decomposition (Selinger 2003, sections 2.1.1 to 2.1.3): split the mask into closed boundary loops on the
// pixel-corner lattice, resolve diagonal ambiguities by a rule, and drop speckles.
//
// Conventions: pixel (x, y) covers [x, x+1] x [y, y+1], y grows downward. A loop walks lattice edges with the current
// foreground on its right-hand side (on screen), so every loop found is clockwise on screen and has positive shoelace area.
import type { BinaryMask } from './mask.js';
import type { AmbiguityRule } from './types.js';

export interface BoundaryLoop {
  /** Lattice vertices v0..v(n-1); the loop closes back to v0. */
  readonly xs: Int32Array;
  readonly ys: Int32Array;
  /** True when the loop encloses original background (a hole), false for foreground. */
  readonly hole: boolean;
  /** Enclosed area in lattice units (pixels of the traced mask). */
  readonly area: number;
  /** Index of the innermost enclosing loop in the returned list, or -1. */
  readonly parent: number;
}

/** Bit per step direction, to tell whether a run of edges used all four. */
export const STEP_RIGHT = 1;
export const STEP_LEFT = 2;
export const STEP_DOWN = 4;
export const STEP_UP = 8;

export function stepBit(dx: number, dy: number): number {
  return dx > 0 ? STEP_RIGHT : dx < 0 ? STEP_LEFT : dy > 0 ? STEP_DOWN : STEP_UP;
}

interface RawLoop { xs: Int32Array; ys: Int32Array; hole: boolean; area: number; parent: number }

/**
 * Decompose `mask` into boundary loops. Loops come out in raster order of their first pixel, so a loop always precedes the
 * loops it encloses. Loops with area below `minArea` are dropped together with every loop inside them.
 */
export function extractLoops(mask: BinaryMask, rule: AmbiguityRule, minArea: number): BoundaryLoop[] {
  const { width, height, bits: original } = mask;
  const work = Uint8Array.from(original);
  const owner = new Int32Array(width * height).fill(-1);
  const scratch = new Uint8Array(width * height);
  const loops: RawLoop[] = [];
  for (let start = 0; start < work.length; start++) {
    if (!work[start]) continue;
    const x0 = start % width;
    const y0 = (start - x0) / width;
    const hole = original[start] === 0;
    const { xs, ys } = walkLoop(work, original, width, height, x0, y0, hole, rule);
    const index = loops.length;
    loops.push({ xs, ys, hole, area: shoelace(xs, ys), parent: owner[start]! });
    clearInterior(work, owner, scratch, width, xs, ys, index);
  }
  // Speckle removal. Parents precede children, so one forward pass propagates a drop to everything inside.
  const dropped = new Uint8Array(loops.length);
  const renumber = new Int32Array(loops.length).fill(-1);
  const kept: BoundaryLoop[] = [];
  for (let index = 0; index < loops.length; index++) {
    const loop = loops[index]!;
    if (loop.area < minArea || (loop.parent >= 0 && dropped[loop.parent])) { dropped[index] = 1; continue; }
    renumber[index] = kept.length;
    kept.push({ ...loop, parent: loop.parent >= 0 ? renumber[loop.parent]! : -1 });
  }
  return kept;
}

function pixel(bits: Uint8Array, width: number, height: number, x: number, y: number): number {
  return x < 0 || y < 0 || x >= width || y >= height ? 0 : bits[y * width + x]!;
}

/**
 * Follow the boundary from the top-left corner of pixel (x0, y0), the first foreground pixel in raster order, whose top and
 * left neighbours are therefore background. The first step goes right along the top edge.
 */
function walkLoop(work: Uint8Array, original: Uint8Array, width: number, height: number, x0: number, y0: number,
  hole: boolean, rule: AmbiguityRule): { xs: Int32Array; ys: Int32Array } {
  const xs: number[] = [];
  const ys: number[] = [];
  let x = x0;
  let y = y0;
  let dx = 1;
  let dy = 0;
  do {
    xs.push(x); ys.push(y);
    x += dx; y += dy;
    if (x === x0 && y === y0) break;
    // Right-hand normal on screen (y down) is (-dy, dx). The pixel ahead-right has its centre at v + (d + r) / 2, the one
    // ahead-left at v + (d - r) / 2; a centre offset of +1/2 maps to the pixel index v, -1/2 to v - 1.
    const rx = -dy;
    const ry = dx;
    const aheadRight = pixel(work, width, height, x + (dx + rx > 0 ? 0 : -1), y + (dy + ry > 0 ? 0 : -1));
    const aheadLeft = pixel(work, width, height, x + (dx - rx > 0 ? 0 : -1), y + (dy - ry > 0 ? 0 : -1));
    let turn: 'left' | 'right' | 'straight';
    if (aheadRight && aheadLeft) turn = 'left';
    else if (aheadRight) turn = 'straight';
    else if (!aheadLeft) turn = 'right';
    else turn = resolveAmbiguity(original, width, height, x, y, hole, rule);
    if (turn === 'right') { const t = dx; dx = -dy; dy = t; }
    else if (turn === 'left') { const t = dx; dx = dy; dy = -t; }
  } while (xs.length <= 4 * width * height + 4);
  return { xs: Int32Array.from(xs), ys: Int32Array.from(ys) };
}

/**
 * Diagonal configuration: foreground behind-right and ahead-left. Turning left keeps both current-foreground pixels in this
 * loop (connects them); turning right separates them. In a hole loop the current foreground is original background, so the
 * colour-based rules flip.
 */
function resolveAmbiguity(original: Uint8Array, width: number, height: number, x: number, y: number, hole: boolean,
  rule: AmbiguityRule): 'left' | 'right' {
  if (rule === 'left' || rule === 'right') return rule;
  let connectForeground: boolean;
  if (rule === 'foreground') connectForeground = true;
  else if (rule === 'background') connectForeground = false;
  else {
    const majority = neighbourhoodMajority(original, width, height, x, y);
    // Ties after the widest window connect foreground.
    connectForeground = majority === 0 ? true : (rule === 'minority') === (majority < 0);
  }
  return connectForeground !== hole ? 'left' : 'right';
}

/** +1 if original foreground is the majority in the widening window around vertex (x, y), -1 if background is, 0 if tied. */
export function neighbourhoodMajority(original: Uint8Array, width: number, height: number, x: number, y: number): number {
  for (let radius = 2; radius <= 4; radius++) {
    let foreground = 0;
    for (let row = y - radius; row < y + radius; row++) {
      for (let column = x - radius; column < x + radius; column++) foreground += pixel(original, width, height, column, row);
    }
    const total = 4 * radius * radius;
    if (2 * foreground > total) return 1;
    if (2 * foreground < total) return -1;
  }
  return 0;
}

/** Twice-signed area halved; positive for the clockwise-on-screen loops this module produces. */
export function shoelace(xs: Int32Array, ys: Int32Array): number {
  let sum = 0;
  const n = xs.length;
  for (let index = 0; index < n; index++) {
    const next = index + 1 === n ? 0 : index + 1;
    sum += xs[index]! * ys[next]! - xs[next]! * ys[index]!;
  }
  return sum / 2;
}

/**
 * Remove the loop from the working mask by inverting its interior (section 2.1.1) and record it as the innermost owner of
 * every interior pixel. Each vertical edge flips its row from the edge to the loop's right bound; interior pixels are flipped
 * an odd number of times, everything else an even number.
 */
function clearInterior(work: Uint8Array, owner: Int32Array, scratch: Uint8Array, width: number, xs: Int32Array, ys: Int32Array,
  index: number): void {
  const n = xs.length;
  let minX = Infinity; let maxX = -Infinity; let minY = Infinity; let maxY = -Infinity;
  for (let k = 0; k < n; k++) {
    minX = Math.min(minX, xs[k]!); maxX = Math.max(maxX, xs[k]!);
    minY = Math.min(minY, ys[k]!); maxY = Math.max(maxY, ys[k]!);
  }
  for (let k = 0; k < n; k++) {
    const next = k + 1 === n ? 0 : k + 1;
    if (xs[k] !== xs[next]) continue;
    const row = Math.min(ys[k]!, ys[next]!) * width;
    for (let column = xs[k]!; column < maxX; column++) { work[row + column]! ^= 1; scratch[row + column]! ^= 1; }
  }
  for (let y = minY; y < maxY; y++) {
    const row = y * width;
    for (let x = minX; x < maxX; x++) {
      if (scratch[row + x]) { owner[row + x] = index; scratch[row + x] = 0; }
    }
  }
}
