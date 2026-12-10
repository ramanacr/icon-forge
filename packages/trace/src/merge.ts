// Stage 6, optional curve merging (Selinger 2003, section 2.4). A run of adjacent smooth vertices that all turn the same way
// and turn by less than 179 degrees in total may be replaced by one cubic from the run's first midpoint to its last. That cubic
// is tangent to the first and last polygon edges (so its control points lie on the segments to their intersection O, a
// fraction alpha of the way, as in section 2.3.2), and alpha is fixed by requiring the same enclosed area as the run. It is
// accepted only if, at every interior polygon edge and every vertex's tangent line L_i, its matching tangent point stays
// within the tolerance; a shortest-path pass then picks the decomposition with the fewest pieces, then the least squared error.
import type { VertexShape } from './corners.js';

export type Piece =
  | { readonly kind: 'corner'; readonly vertex: number }
  | { readonly kind: 'curve'; readonly first: number; readonly last: number;
      readonly c1x: number; readonly c1y: number; readonly c2x: number; readonly c2y: number;
      readonly endX: number; readonly endY: number };

/** sin(1 degree), written out so no transcendental function is evaluated at run time. */
const SIN_ONE_DEGREE = 0.01745240643728351;

function cross(ax: number, ay: number, bx: number, by: number): number { return ax * by - ay * bx; }
function dot(ax: number, ay: number, bx: number, by: number): number { return ax * bx + ay * by; }

/**
 * Where to start the cyclic sequence so that no mergeable run wraps around: just after the first corner, else at the first
 * change of turning direction, else at vertex 0 (a closed convex curve, where a wrapping merge is simply not considered).
 */
export function sequenceStart(shapes: readonly VertexShape[]): number {
  const m = shapes.length;
  for (let i = 0; i < m; i++) if (shapes[i]!.corner) return (i + 1) % m;
  for (let i = 0; i < m; i++) if (shapes[i]!.turn !== shapes[(i + m - 1) % m]!.turn) return i;
  return 0;
}

function singlePiece(shapes: readonly VertexShape[], index: number): Piece {
  const s = shapes[index]!;
  if (s.corner) return { kind: 'corner', vertex: index };
  const t = s.curveAlpha;
  return { kind: 'curve', first: index, last: index,
    c1x: s.fromX + t * (s.ax - s.fromX), c1y: s.fromY + t * (s.ay - s.fromY),
    c2x: s.toX + t * (s.ax - s.toX), c2y: s.toY + t * (s.ay - s.toY), endX: s.toX, endY: s.toY };
}

/** The cyclic sequence of pieces, starting at `sequenceStart`. */
export function planPieces(shapes: readonly VertexShape[], merge: boolean, tolerance: number): Piece[] {
  const m = shapes.length;
  const start = sequenceStart(shapes);
  const at = (position: number): number => (start + position) % m;
  if (!merge) return Array.from({ length: m }, (_, position) => singlePiece(shapes, at(position)));
  const count = new Float64Array(m + 1).fill(Infinity);
  const penalty = new Float64Array(m + 1).fill(Infinity);
  const from = new Int32Array(m + 1).fill(-1);
  const chosen: (Piece | undefined)[] = new Array<Piece | undefined>(m + 1);
  count[0] = 0; penalty[0] = 0;
  const relax = (source: number, target: number, piece: Piece, cost: number): void => {
    const nextCount = count[source]! + 1;
    const nextPenalty = penalty[source]! + cost;
    if (nextCount < count[target]! || (nextCount === count[target]! && nextPenalty < penalty[target]!)) {
      count[target] = nextCount; penalty[target] = nextPenalty; from[target] = source; chosen[target] = piece;
    }
  };
  for (let p = 0; p < m; p++) {
    relax(p, p + 1, singlePiece(shapes, at(p)), 0);
    const first = at(p);
    const head = shapes[first]!;
    if (head.corner || head.turn === 0) continue;
    const before = shapes[(first + m - 1) % m]!;
    const e0x = head.ax - before.ax; const e0y = head.ay - before.ay;
    const e0len = Math.sqrt(e0x * e0x + e0y * e0y);
    for (let q = p + 1; q < m; q++) {
      const last = at(q);
      const tail = shapes[last]!;
      if (tail.corner || tail.turn !== head.turn) break;
      const after = shapes[(last + 1) % m]!;
      const ekx = after.ax - tail.ax; const eky = after.ay - tail.ay;
      const turned = head.turn * cross(e0x, e0y, ekx, eky);
      const ahead = dot(e0x, e0y, ekx, eky);
      if (turned <= 0 || (ahead < 0 && turned < SIN_ONE_DEGREE * e0len * Math.sqrt(ekx * ekx + eky * eky))) break;
      const candidate = mergedCurve(shapes, start, p, q, tolerance);
      if (candidate) relax(p, q + 1, candidate.piece, candidate.penalty);
    }
  }
  const pieces: Piece[] = [];
  for (let position = m; position > 0; position = from[position]!) pieces.push(chosen[position]!);
  return pieces.reverse();
}

interface Cubic { x0: number; y0: number; x1: number; y1: number; x2: number; y2: number; x3: number; y3: number }

function pointAt(c: Cubic, t: number): { x: number; y: number } {
  const s = 1 - t;
  const w0 = s * s * s; const w1 = 3 * t * s * s; const w2 = 3 * t * t * s; const w3 = t * t * t;
  return { x: w0 * c.x0 + w1 * c.x1 + w2 * c.x2 + w3 * c.x3, y: w0 * c.y0 + w1 * c.y1 + w2 * c.y2 + w3 * c.y3 };
}

/** Parameter in [0, 1] where the cubic's tangent points along (wx, wy), or undefined. */
export function tangentParameter(c: Cubic, wx: number, wy: number): number | undefined {
  const d0x = c.x1 - c.x0; const d0y = c.y1 - c.y0;
  const d1x = c.x2 - c.x1; const d1y = c.y2 - c.y1;
  const d2x = c.x3 - c.x2; const d2y = c.y3 - c.y2;
  const q0 = cross(d0x, d0y, wx, wy); const q1 = cross(d1x, d1y, wx, wy); const q2 = cross(d2x, d2y, wx, wy);
  const a = q0 - 2 * q1 + q2; const b = 2 * (q1 - q0); const k = q0;
  const roots: number[] = [];
  const scale = Math.abs(q0) + Math.abs(q1) + Math.abs(q2);
  if (Math.abs(a) <= 1e-12 * scale) {
    if (b !== 0) roots.push(-k / b);
  } else {
    let disc = b * b - 4 * a * k;
    if (disc < 0 && disc > -1e-12 * scale * scale) disc = 0;
    if (disc >= 0) {
      const root = Math.sqrt(disc);
      roots.push((-b - root) / (2 * a), (-b + root) / (2 * a));
    }
  }
  for (const raw of roots) {
    if (!(raw >= -1e-9 && raw <= 1 + 1e-9)) continue;
    const t = Math.min(1, Math.max(0, raw));
    const s = 1 - t;
    const tx = s * s * d0x + 2 * t * s * d1x + t * t * d2x;
    const ty = s * s * d0y + 2 * t * s * d1y + t * t * d2y;
    if (dot(tx, ty, wx, wy) > 0) return t;
  }
  return undefined;
}

/** Candidate single cubic for the run of sequence positions p..q, with its penalty, or undefined if not acceptable. */
function mergedCurve(shapes: readonly VertexShape[], start: number, p: number, q: number, tolerance: number):
  { piece: Piece; penalty: number } | undefined {
  const m = shapes.length;
  const at = (position: number): number => (start + position) % m;
  const head = shapes[at(p)]!;
  const tail = shapes[at(q)]!;
  const before = shapes[(at(p) + m - 1) % m]!;
  const after = shapes[(at(q) + 1) % m]!;
  const bx0 = head.fromX; const by0 = head.fromY;
  const bx3 = tail.toX; const by3 = tail.toY;
  const e0x = head.ax - before.ax; const e0y = head.ay - before.ay;
  const ekx = after.ax - tail.ax; const eky = after.ay - tail.ay;
  const denominator = cross(e0x, e0y, ekx, eky);
  if (denominator === 0) return undefined;
  const reach = cross(bx3 - bx0, by3 - by0, ekx, eky) / denominator;
  const ox = bx0 + reach * e0x; const oy = by0 + reach * e0y;
  if (!(dot(ox - bx0, oy - by0, e0x, e0y) > 0 && dot(bx3 - ox, by3 - oy, ekx, eky) > 0)) return undefined;
  // Signed area enclosed by the run and the chord: the midpoint polygon plus each cubic's area over its own chord,
  // 3/10 (4 alpha - alpha^2) times the signed area of its control triangle (section 2.3.2 with alpha = beta).
  let area = 0;
  let px = bx0; let py = by0;
  for (let position = p; position <= q; position++) {
    const s = shapes[at(position)]!;
    area += (px * s.toY - s.toX * py) / 2;
    px = s.toX; py = s.toY;
    const triangle = cross(s.ax - s.fromX, s.ay - s.fromY, s.toX - s.fromX, s.toY - s.fromY) / 2;
    area += (3 / 10) * (4 * s.curveAlpha - s.curveAlpha * s.curveAlpha) * triangle;
  }
  area += (px * by0 - bx0 * py) / 2;
  const triangle = cross(ox - bx0, oy - by0, bx3 - bx0, by3 - by0) / 2;
  if (triangle === 0) return undefined;
  const ratio = (10 * area) / (3 * triangle);
  if (!(ratio > 0 && ratio <= 3)) return undefined;
  const alpha = 2 - Math.sqrt(4 - ratio);
  const cubic: Cubic = { x0: bx0, y0: by0, x1: bx0 + alpha * (ox - bx0), y1: by0 + alpha * (oy - by0),
    x2: bx3 + alpha * (ox - bx3), y2: by3 + alpha * (oy - by3), x3: bx3, y3: by3 };
  let penalty = 0;
  // Interior polygon edges a_i a_(i+1): the tangent point must project inside the edge and lie within the tolerance of it.
  for (let position = p; position < q; position++) {
    const s = shapes[at(position)]!;
    const n = shapes[at(position + 1)]!;
    const wx = n.ax - s.ax; const wy = n.ay - s.ay;
    const t = tangentParameter(cubic, wx, wy);
    if (t === undefined) return undefined;
    const z = pointAt(cubic, t);
    const lengthSquared = wx * wx + wy * wy;
    const along = dot(z.x - s.ax, z.y - s.ay, wx, wy) / lengthSquared;
    if (along < 0 || along > 1) return undefined;
    const distance = Math.abs(cross(wx, wy, z.x - s.ax, z.y - s.ay)) / Math.sqrt(lengthSquared);
    if (distance > tolerance) return undefined;
    penalty += distance * distance;
  }
  // Each vertex's line L_i (section 2.3.3): the tangent point parallel to the chord must not fall more than the tolerance
  // beyond L_i, measured towards the chord.
  for (let position = p; position <= q; position++) {
    const s = shapes[at(position)]!;
    const wx = s.toX - s.fromX; const wy = s.toY - s.fromY;
    const t = tangentParameter(cubic, wx, wy);
    if (t === undefined) return undefined;
    const z = pointAt(cubic, t);
    const length = Math.sqrt(wx * wx + wy * wy);
    let nx = -wy / length; let ny = wx / length;
    if (dot(nx, ny, s.ax - s.fromX, s.ay - s.fromY) < 0) { nx = -nx; ny = -ny; }
    const height = dot(nx, ny, s.ax - s.fromX, s.ay - s.fromY);
    const halfWidth = (Math.abs(nx) + Math.abs(ny)) / 2;
    const offset = dot(nx, ny, z.x - s.fromX, z.y - s.fromY) - (height - halfWidth);
    if (offset < -tolerance) return undefined;
    penalty += offset * offset;
  }
  return { penalty, piece: { kind: 'curve', first: at(p), last: at(q), c1x: cubic.x1, c1y: cubic.y1, c2x: cubic.x2,
    c2y: cubic.y2, endX: bx3, endY: by3 } };
}
