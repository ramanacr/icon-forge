/**
 * Engine-independent trigonometry (ADR-018 determinism, S-01).
 *
 * `Math.sin/cos/tan/atan2/acos/hypot` are not required by ECMAScript to be correctly rounded, and V8,
 * SpiderMonkey and JavaScriptCore differ in the last ulp. After 0.001 quantization such differences
 * flip coordinates that land near a half-quantum boundary, breaking Node/browser parity. These
 * functions use only IEEE-754 +, -, *, / and `Math.sqrt` (correctly rounded everywhere), so they return
 * bit-identical results in every engine. Kernels follow fdlibm; accuracy is within a few ulp.
 */

export const DPI = 3.141592653589793;
const PIO2_HI = 1.57079632673412561417e+00; // first 33 bits of pi/2
const PIO2_LO = 6.07710050650619224932e-11; // pi/2 - PIO2_HI
const TWO_OVER_PI = 6.36619772367581382433e-01;

function kernelSin(x: number): number {
  const z = x * x;
  return x + x * z * (-1.66666666666666324348e-01 + z * (8.33333333332248946124e-03 + z * (-1.98412698298579493134e-04
    + z * (2.75573137070700676789e-06 + z * (-2.50507602534068634195e-08 + z * 1.58969099521155010221e-10)))));
}

function kernelCos(x: number): number {
  const z = x * x;
  return 1 - 0.5 * z + z * z * (4.16666666666666019037e-02 + z * (-1.38888888888741095749e-03 + z * (2.48015872894767294178e-05
    + z * (-2.75573143513906633035e-07 + z * (2.08757232129817482790e-09 + z * -1.13596475577881948265e-11)))));
}

/** Returns [sin x, cos x]. Valid for |x| ≤ 2^19·π/2 (far beyond any SVG angle in radians). */
export function dSinCos(x: number): [number, number] {
  if (!Number.isFinite(x) || Math.abs(x) > 823_549) throw new RangeError('math.angle-out-of-range');
  const k = Math.round(x * TWO_OVER_PI);
  const r = (x - k * PIO2_HI) - k * PIO2_LO;
  const s = kernelSin(r);
  const c = kernelCos(r);
  switch (((k % 4) + 4) % 4) {
    case 0: return [s, c];
    case 1: return [c, -s];
    case 2: return [-s, -c];
    default: return [-c, s];
  }
}

/** sin/cos of an angle in degrees; exact for multiples of 90°. */
export function dSinCosDegrees(degrees: number): [number, number] {
  if (!Number.isFinite(degrees)) throw new RangeError('math.angle-out-of-range');
  const reduced = degrees % 360; // exact in IEEE-754
  if (reduced % 90 === 0) {
    const quadrant = ((reduced / 90) % 4 + 4) % 4;
    return ([[0, 1], [1, 0], [0, -1], [-1, 0]] as [number, number][])[quadrant]!;
  }
  return dSinCos(reduced * (DPI / 180));
}

export function dTanDegrees(degrees: number): number {
  const [s, c] = dSinCosDegrees(degrees);
  if (c === 0) throw new RangeError('math.tan-undefined');
  return s / c;
}

const ATAN_HI = [4.63647609000806093515e-01, 7.85398163397448278999e-01, 9.82793723247329054082e-01, 1.57079632679489655800e+00];
const ATAN_LO = [2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17];
const AT = [3.33333333333329318027e-01, -1.99999999998764832476e-01, 1.42857142725034663711e-01, -1.11111104054623557880e-01,
  9.09088713343650656196e-02, -7.69187620504482999495e-02, 6.66107313738753120669e-02, -5.83357013379057348645e-02,
  4.97687799461593236017e-02, -3.65315727442169155270e-02, 1.62858201153657823623e-02] as const;

export function dAtan(x: number): number {
  if (Number.isNaN(x)) return x;
  const sign = x < 0 ? -1 : 1;
  let ax = Math.abs(x);
  if (ax >= 2 ** 66) return sign * (ATAN_HI[3]! + ATAN_LO[3]!);
  let id = -1;
  if (ax < 0.4375) {
    if (ax < 2 ** -27) return x;
  } else if (ax < 1.1875) {
    if (ax < 0.6875) { id = 0; ax = (2 * ax - 1) / (2 + ax); } else { id = 1; ax = (ax - 1) / (ax + 1); }
  } else if (ax < 2.4375) { id = 2; ax = (ax - 1.5) / (1 + 1.5 * ax); } else { id = 3; ax = -1 / ax; }
  const z = ax * ax;
  const w = z * z;
  const s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
  const s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
  if (id < 0) return sign * (ax - ax * (s1 + s2));
  return sign * (ATAN_HI[id]! - ((ax * (s1 + s2) - ATAN_LO[id]!) - ax));
}

export function dAtan2(y: number, x: number): number {
  if (x === 0) return y > 0 ? DPI / 2 : y < 0 ? -DPI / 2 : 0;
  const base = dAtan(y / x);
  if (x > 0) return base;
  return y >= 0 ? base + DPI : base - DPI;
}

export function dAcos(x: number): number {
  const clamped = Math.min(1, Math.max(-1, x));
  return dAtan2(Math.sqrt((1 - clamped) * (1 + clamped)), clamped);
}

/** Overflow is impossible for import-bounded inputs (|v| ≤ 1e6); sqrt is correctly rounded. */
export function dHypot(x: number, y: number): number { return Math.sqrt(x * x + y * y); }
