// Colour maths for the quantiser (ADR-030, T3). Everything here uses only + - * / and comparisons, so a colour comes out bit-identical in
// every engine: the sRGB transfer function is a 256-entry table built once with Newton iterations (no `Math.pow`), and the cube roots
// of the OKLab conversion are Newton iterations too (no `Math.cbrt`).

export interface Rgb { readonly r: number; readonly g: number; readonly b: number }

/**
 * Fifth root of x in [0, 1] by Newton's method from above: y' = (4y + x / y^4) / 5 converges monotonically to x^(1/5) from y = 1.
 * A fixed number of steps (no data-dependent stop) keeps the result identical everywhere.
 */
function fifthRoot(x: number): number {
  if (x <= 0) return 0;
  let y = 1;
  for (let step = 0; step < 80; step++) { const y2 = y * y; y = (4 * y + x / (y2 * y2)) / 5; }
  return y;
}

/** sRGB (0..255) to linear light (0..1), IEC 61966-2-1: c / 12.92 up to 0.04045, else ((c + 0.055) / 1.055)^2.4, with t^2.4 = t^2 * (t^2)^(1/5). */
export const SRGB_TO_LINEAR: Float64Array = (() => {
  const table = new Float64Array(256);
  for (let value = 0; value < 256; value++) {
    const c = value / 255;
    if (c <= 0.04045) { table[value] = c / 12.92; continue; }
    const t = (c + 0.055) / 1.055;
    const t2 = t * t;
    table[value] = t2 * fifthRoot(t2);
  }
  return table;
})();

/** Cube root of x >= 0: range reduction by factors of 8, a linear first guess on [1/8, 1] and five Newton steps (error below 1e-12). */
export function cubeRoot(x: number): number {
  if (!(x > 0)) return 0;
  let scale = 1;
  let v = x;
  while (v < 0.125) { v *= 8; scale *= 0.5; }
  while (v > 1) { v /= 8; scale *= 2; }
  let y = 0.4286 + 0.5714 * v;
  for (let step = 0; step < 5; step++) y = (2 * y + v / (y * y)) / 3;
  return y * scale;
}

/**
 * sRGB (0..255 each) to OKLab (Ottosson, "A perceptual color space for image processing", 2020), written to out[at..at+2] as L, a, b.
 * OKLab is perceptually even enough that straight Euclidean distance is a sensible "how different do these look" measure.
 */
export function toOklab(r: number, g: number, b: number, out: Float64Array, at: number): void {
  const lr = SRGB_TO_LINEAR[r]!; const lg = SRGB_TO_LINEAR[g]!; const lb = SRGB_TO_LINEAR[b]!;
  const l = cubeRoot(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = cubeRoot(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = cubeRoot(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  out[at] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[at + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[at + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
}

const HEX = '0123456789abcdef';

/** `#rrggbb`, lower case. */
export function hexOf(color: Rgb): string {
  return `#${HEX[color.r >> 4]}${HEX[color.r & 15]}${HEX[color.g >> 4]}${HEX[color.g & 15]}${HEX[color.b >> 4]}${HEX[color.b & 15]}`;
}

/** Squared Euclidean distance in sRGB (0..255 per channel). Blends made by anti-aliasing are linear in these coordinates. */
export function rgbDistance2(ar: number, ag: number, ab: number, br: number, bg: number, bb: number): number {
  const dr = ar - br; const dg = ag - bg; const db = ab - bb;
  return dr * dr + dg * dg + db * db;
}
