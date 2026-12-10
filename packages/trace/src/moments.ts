// Prefix sums of vertex coordinates and their products over a loop walked twice, so that the mean, variance and covariance of
// any cyclic run of vertices cost O(1) (Selinger 2003, section 2.2.3, last paragraph; reused for the line fits of 2.3.1).

export interface LoopMoments {
  readonly size: number;
  /** Coordinates are taken relative to this origin (the first vertex) to keep the sums small. */
  readonly originX: number;
  readonly originY: number;
  /** Entry k holds the sum over unrolled vertices 0..k-1, for k = 0..2n. */
  readonly sx: Float64Array;
  readonly sy: Float64Array;
  readonly sxx: Float64Array;
  readonly sxy: Float64Array;
  readonly syy: Float64Array;
}

export function loopMoments(xs: Int32Array, ys: Int32Array): LoopMoments {
  const n = xs.length;
  const originX = xs[0]!;
  const originY = ys[0]!;
  const sx = new Float64Array(2 * n + 1);
  const sy = new Float64Array(2 * n + 1);
  const sxx = new Float64Array(2 * n + 1);
  const sxy = new Float64Array(2 * n + 1);
  const syy = new Float64Array(2 * n + 1);
  for (let k = 0; k < 2 * n; k++) {
    const x = xs[k % n]! - originX;
    const y = ys[k % n]! - originY;
    sx[k + 1] = sx[k]! + x;
    sy[k + 1] = sy[k]! + y;
    sxx[k + 1] = sxx[k]! + x * x;
    sxy[k + 1] = sxy[k]! + x * y;
    syy[k + 1] = syy[k]! + y * y;
  }
  return { size: n, originX, originY, sx, sy, sxx, sxy, syy };
}

/** Means over the unrolled vertex run first..last inclusive (0 <= first <= last < 2n), relative to the origin. */
export interface RunMeans { count: number; x: number; y: number; xx: number; xy: number; yy: number }

export function runMeans(moments: LoopMoments, first: number, last: number): RunMeans {
  const count = last - first + 1;
  const end = last + 1;
  return {
    count,
    x: (moments.sx[end]! - moments.sx[first]!) / count,
    y: (moments.sy[end]! - moments.sy[first]!) / count,
    xx: (moments.sxx[end]! - moments.sxx[first]!) / count,
    xy: (moments.sxy[end]! - moments.sxy[first]!) / count,
    yy: (moments.syy[end]! - moments.syy[first]!) / count,
  };
}
