// Keyline guides: safe area, keyline shapes, centre lines and diagonals for a grid, plus point projection for snapping.
import type { Point, SketchStyle } from './types.js';
import { defaultSafeArea } from './options.js';
import { dist, segmentDistance } from './vec.js';

export interface GuideLine { id: string; x1: number; y1: number; x2: number; y2: number }
export interface GuideCircle { id: string; cx: number; cy: number; r: number }
export interface GuideRect { id: string; x: number; y: number; width: number; height: number; rx: number }
export interface GuidePoint { id: string; x: number; y: number }

export interface KeylineGuides {
  grid: { width: number; height: number };
  /** The live area inside the safe-area margins. */
  safeArea: GuideRect;
  centre: Point;
  /** Centre lines, then the safe area's diagonals. */
  lines: GuideLine[];
  /** The keyline circle. */
  circles: GuideCircle[];
  /** The safe area, then the keyline square, portrait and landscape rectangles. */
  rects: GuideRect[];
  /** Snap points: the centre and the corners of the safe area and of each keyline rectangle. */
  points: GuidePoint[];
}

/** Proportions of the keyline shapes to the live area L (the smaller side of the safe area); see ADR-037. */
export const KEYLINE_PROPORTIONS = { circle: 1, square: 0.88, short: 0.78 } as const;

/** Nearest number to `value` with the same parity as `like` (keyline edges then land on whole units in a centred grid). */
function sameParity(value: number, like: number): number {
  const offset = ((Math.round(like) % 2) + 2) % 2;
  return Math.round((value - offset) / 2) * 2 + offset;
}

/**
 * The guide geometry for a grid. Sizes for the presets (L is the live area):
 * 16 (L 14): circle Ø14, square 12, portrait 10×14; 24 (L 20): circle Ø20, square 18, portrait 16×20;
 * 32 (L 26): circle Ø26, square 22, portrait 20×26. Landscape is the portrait rotated.
 */
export function keylineGuides(grid: number | { width: number; height: number }, safeArea?: SketchStyle['safeArea'], cornerRadius = 0): KeylineGuides {
  const size = typeof grid === 'number' ? { width: grid, height: grid } : { width: grid.width, height: grid.height };
  const margins = safeArea ?? defaultSafeArea(Math.min(size.width, size.height));
  const safe = { id: 'safe-area', x: margins.left, y: margins.top, width: size.width - margins.left - margins.right,
    height: size.height - margins.top - margins.bottom, rx: 0 };
  const centre = { x: safe.x + safe.width / 2, y: safe.y + safe.height / 2 };
  const live = Math.min(safe.width, safe.height);
  const parity = Math.min(size.width, size.height);
  const square = Math.min(live, sameParity(live * KEYLINE_PROPORTIONS.square, parity));
  const short = Math.min(live, sameParity(live * KEYLINE_PROPORTIONS.short, parity));
  const radius = Math.max(0, Math.min(cornerRadius, short / 2));
  const rect = (id: string, width: number, height: number): GuideRect =>
    ({ id, x: centre.x - width / 2, y: centre.y - height / 2, width, height, rx: radius });
  const rects = [safe, rect('keyline-square', square, square), rect('keyline-portrait', short, live), rect('keyline-landscape', live, short)];
  const lines: GuideLine[] = [
    { id: 'centre-vertical', x1: centre.x, y1: 0, x2: centre.x, y2: size.height },
    { id: 'centre-horizontal', x1: 0, y1: centre.y, x2: size.width, y2: centre.y },
    { id: 'diagonal-down', x1: safe.x, y1: safe.y, x2: safe.x + safe.width, y2: safe.y + safe.height },
    { id: 'diagonal-up', x1: safe.x, y1: safe.y + safe.height, x2: safe.x + safe.width, y2: safe.y },
  ];
  const points: GuidePoint[] = [{ id: 'centre', x: centre.x, y: centre.y }];
  for (const r of rects) {
    points.push({ id: `${r.id}:top-left`, x: r.x, y: r.y }, { id: `${r.id}:top-right`, x: r.x + r.width, y: r.y },
      { id: `${r.id}:bottom-right`, x: r.x + r.width, y: r.y + r.height }, { id: `${r.id}:bottom-left`, x: r.x, y: r.y + r.height });
  }
  return { grid: size, safeArea: safe, centre, lines, circles: [{ id: 'keyline-circle', cx: centre.x, cy: centre.y, r: live / 2 }], rects, points };
}

function projectOnSegment(p: Point, a: Point, b: Point): Point {
  const abx = b.x - a.x; const aby = b.y - a.y;
  const l2 = abx * abx + aby * aby;
  if (l2 <= 0) return { ...a };
  let t = ((p.x - a.x) * abx + (p.y - a.y) * aby) / l2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return { x: a.x + abx * t, y: a.y + aby * t };
}

/** Rect edges as segments (corner rounding ignored for snapping). */
function rectEdges(r: GuideRect): [Point, Point][] {
  const a = { x: r.x, y: r.y }; const b = { x: r.x + r.width, y: r.y };
  const c = { x: r.x + r.width, y: r.y + r.height }; const d = { x: r.x, y: r.y + r.height };
  return [[a, b], [b, c], [c, d], [d, a]];
}

/** A guide near a point: its id, the nearest point on it, and how it runs (`line` for straight guides). */
export interface GuideHit { id: string; point: Point; direction: GuideDirection | 'point'; line?: { x1: number; y1: number; x2: number; y2: number } }

/** Which way a guide runs, so a snap can still round the coordinate along it to the grid. */
export type GuideDirection = 'horizontal' | 'vertical' | 'diagonal' | 'other';

/**
 * The nearest guide to `p` within `radius`: guide points first (a point within the radius always wins over a line or
 * circle), then lines, rectangle edges and circles. Ties keep the earlier guide in the order above.
 */
export function nearestGuide(p: Point, guides: KeylineGuides, radius: number, circles = true): GuideHit | null {
  let best: (GuideHit & { d: number }) | null = null;
  for (const g of guides.points) {
    const d = dist(p, g);
    if (d <= radius && (!best || d < best.d)) best = { id: g.id, point: { x: g.x, y: g.y }, direction: 'point', d };
  }
  if (best) return { id: best.id, point: best.point, direction: best.direction };
  const consider = (id: string, a: Point, b: Point): void => {
    const d = segmentDistance(p, a, b);
    if (d <= radius && (!best || d < best.d)) {
      const direction: GuideDirection = a.y === b.y ? 'horizontal' : a.x === b.x ? 'vertical'
        : Math.abs(b.x - a.x) === Math.abs(b.y - a.y) ? 'diagonal' : 'other';
      best = { id, point: projectOnSegment(p, a, b), direction, line: { x1: a.x, y1: a.y, x2: b.x, y2: b.y }, d };
    }
  };
  for (const line of guides.lines) consider(line.id, { x: line.x1, y: line.y1 }, { x: line.x2, y: line.y2 });
  for (const r of guides.rects) for (const [a, b] of rectEdges(r)) consider(r.id, a, b);
  for (const c of circles ? guides.circles : []) {
    const dx = p.x - c.cx; const dy = p.y - c.cy;
    const l = Math.sqrt(dx * dx + dy * dy);
    const d = Math.abs(l - c.r);
    if (l > 1e-9 && d <= radius && (!best || d < best.d)) best = { id: c.id, point: { x: c.cx + (dx / l) * c.r, y: c.cy + (dy / l) * c.r }, direction: 'other', d };
  }
  const found = best as (GuideHit & { d: number }) | null;
  if (!found) return null;
  return found.line ? { id: found.id, point: found.point, direction: found.direction, line: found.line } : { id: found.id, point: found.point, direction: found.direction };
}
