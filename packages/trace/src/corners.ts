// Stage 5, corner analysis and smoothing (Selinger 2003, sections 2.3.2 and 2.3.3). With b_i the midpoint of polygon edge
// a_i a_(i+1), each vertex a_i becomes either a sharp corner (b_(i-1) -> a_i -> b_i) or one cubic from b_(i-1) to b_i whose
// control points sit a fraction alpha of the way towards a_i: c1 = b_(i-1) + alpha (a_i - b_(i-1)), c2 = b_i + alpha (a_i - b_i).

/** Per-vertex decision, kept for curve merging. */
export interface VertexShape {
  readonly ax: number; readonly ay: number;
  /** Midpoint of the incoming edge (b_(i-1)) and of the outgoing edge (b_i). */
  readonly fromX: number; readonly fromY: number;
  readonly toX: number; readonly toY: number;
  /** Smoothing parameter before clamping; corner when >= the threshold. */
  readonly alpha: number;
  readonly corner: boolean;
  /** Clamped alpha used for the cubic (0.55..1); 0 for corners. */
  readonly curveAlpha: number;
  /** +1 or -1 by turning direction at a_i (sign of the cross product of the two edges), 0 if straight. */
  readonly turn: number;
}

export const MIN_CURVE_ALPHA = 0.55;
export const MAX_CURVE_ALPHA = 1;

/**
 * Smoothing parameter at a_i. The line L_i parallel to the chord b_(i-1) b_i that touches the unit square around a_i on the
 * chord side lies at distance h - s from the chord, where h is the distance of a_i from the chord and s = (|n_x| + |n_y|) / 2 the
 * square's half-width along the chord normal n. Similar triangles give gamma = (h - s) / h, and alpha = 4 gamma / 3 makes
 * the cubic touch L_i (its apex is at 3 alpha / 4 of the height). Without normalising:
 * s / h = (|w_x| + |w_y|) / (2 |w x (a_i - b_(i-1))|) with w = b_i - b_(i-1). Negative values (the square crosses the
 * chord) are reported as 0.
 */
export function smoothingAlpha(fromX: number, fromY: number, ax: number, ay: number, toX: number, toY: number): number {
  const wx = toX - fromX;
  const wy = toY - fromY;
  const area = Math.abs(wx * (ay - fromY) - wy * (ax - fromX));
  if (area === 0) return 0;
  const gamma = 1 - (Math.abs(wx) + Math.abs(wy)) / (2 * area);
  return Math.max(0, (4 * gamma) / 3);
}

export function analyseVertices(x: Float64Array, y: Float64Array, cornerThreshold: number): VertexShape[] {
  const m = x.length;
  const shapes: VertexShape[] = [];
  for (let i = 0; i < m; i++) {
    const prev = i === 0 ? m - 1 : i - 1;
    const next = i + 1 === m ? 0 : i + 1;
    const ax = x[i]!; const ay = y[i]!;
    const fromX = (x[prev]! + ax) / 2; const fromY = (y[prev]! + ay) / 2;
    const toX = (ax + x[next]!) / 2; const toY = (ay + y[next]!) / 2;
    const alpha = smoothingAlpha(fromX, fromY, ax, ay, toX, toY);
    const corner = alpha >= cornerThreshold;
    const curveAlpha = corner ? 0 : Math.min(MAX_CURVE_ALPHA, Math.max(MIN_CURVE_ALPHA, alpha));
    const turnCross = (ax - x[prev]!) * (y[next]! - ay) - (ay - y[prev]!) * (x[next]! - ax);
    shapes.push({ ax, ay, fromX, fromY, toX, toY, alpha, corner, curveAlpha, turn: turnCross > 0 ? 1 : turnCross < 0 ? -1 : 0 });
  }
  return shapes;
}
