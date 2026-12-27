// The stroke pipeline: samples → clean and resample → close? → corners → smooth → snap ends → fit cubics → node data, plus
// the smart assists (straighten, shape recognition, snapping). Pure and deterministic.
import type { MatrixV1 } from '@iconforge/project-model';
import { detectClosure, detectCorners, trimHooks } from './corners.js';
import { bezierPoint, endTangent, fitCubics, startTangent, type Cubic } from './fit.js';
import { keylineGuides, type KeylineGuides } from './guides.js';
import { dedupe, orderSamples, resample } from './input.js';
import { resolveSketchOptions } from './options.js';
import {
  dotNode, ellipseNode, lineNode, pathNode, polylineNode, rectNode, rotation, subpathOf, type Piece,
} from './output.js';
import { rdpClosedIndices } from './rdp.js';
import {
  arcCubics, COMPLEXITY, confidenceOf, fitArc, fitEllipses, fitLine, fitPolygon, fitPolyline, fitRect, shapeSize, snapDirection,
  type ShapeFit,
} from './recognize.js';
import { smoothClosed, smoothOpen, SMOOTHING_LEVELS } from './smooth.js';
import { snapPoint, snapValue } from './snap.js';
import type {
  Point, ResolvedSketchOptions, ShapeKind, SketchNode, SketchOptions, SketchRecognition, SketchResult, SketchSample, SketchSnap,
} from './types.js';
import { add, dist, scale, segmentDistance, sub, unit } from './vec.js';

const isResolved = (options: SketchOptions | ResolvedSketchOptions | undefined): options is ResolvedSketchOptions =>
  options !== undefined && 'unit' in options && typeof (options as ResolvedSketchOptions).unit === 'number';

/** Resampling spacing, corner support and tangent reach, per 24 units of grid. */
const SPACING = 0.2;
const CORNER_SUPPORT = 0.8;
const TANGENT_REACH = 0.6;

/**
 * Fit one stroke. Returns null when no sample has finite coordinates. A tap (a stroke shorter than 0.3 units per 24 of
 * grid) becomes a dot the size of the stroke width.
 */
export function fitStroke(samples: readonly SketchSample[], options?: SketchOptions | ResolvedSketchOptions): SketchResult | null {
  const opts = isResolved(options) ? options : resolveSketchOptions(options);
  const u = opts.unit;
  const guides = keylineGuides(opts.style.grid, opts.style.safeArea, opts.style.cornerRadius);
  const ordered = orderSamples(samples);
  if (ordered.length === 0) return null;
  const cleaned = dedupe(ordered, 0.02 * u);
  let travelled = 0;
  for (let i = 1; i < cleaned.length; i++) travelled += dist(cleaned[i - 1]!, cleaned[i]!);
  if (cleaned.length < 2 || travelled < 0.3 * u) return tap(cleaned, ordered.length, opts, guides);

  const spacing = SPACING * u;
  const resampled = resample(cleaned, spacing);
  const support = Math.max(2, Math.round((CORNER_SUPPORT * u) / spacing));
  const ring = detectClosure(resampled, opts.closeDistance);
  const closed = ring !== null;
  const base = ring ?? trimHooks(resampled, support, opts.cornerCos);
  const light = closed ? smoothClosed(base, 1, 1) : smoothOpen(base, 1, 1);
  const corners = detectCorners(light, support, opts.cornerCos, closed);

  const freehand = fitFreehand(base, corners, closed, opts, guides);
  const { candidates, recognized, snaps } = recognise(light, corners, closed, opts, guides);
  const segments = freehand.subpath.segments;
  const last = segments[segments.length - 1];
  const backAtStart = closed && last !== undefined && last.to[0] === freehand.subpath.start[0] && last.to[1] === freehand.subpath.start[1];
  const nodes = segments.length + (backAtStart ? 0 : 1);
  return {
    node: recognized ? recognized.node : freehand.node,
    freehand: freehand.node,
    recognized,
    candidates,
    closed,
    snaps: recognized ? snaps : freehand.snaps,
    freehandSnaps: freehand.snaps,
    stats: {
      samples: ordered.length, points: base.length, corners: corners.length, segments: freehand.subpath.segments.length, nodes,
      maxDeviation: deviation(base, freehand.flat, closed),
    },
  };
}

function tap(points: readonly Point[], samples: number, opts: ResolvedSketchOptions, guides: KeylineGuides): SketchResult {
  let x = 0; let y = 0;
  for (const p of points) { x += p.x; y += p.y; }
  const centre = { x: x / points.length, y: y / points.length };
  const { point, snap } = snapPoint(centre, 'shape', opts, guides, 'vertex');
  const node = dotNode(point, opts);
  const snaps = snap ? [snap] : [];
  return { node, freehand: node, recognized: null, candidates: [], closed: false, snaps, freehandSnaps: snaps,
    stats: { samples, points: points.length, corners: 0, segments: 0, nodes: 1, maxDeviation: 0 } };
}

// ------------------------------------------------------------------------------------------------------------- freehand

/** Move points near one end by `delta`, fading linearly to nothing over `reach` of arc length. */
function warpEnd(points: Point[], delta: Point, fromStart: boolean, reach: number): void {
  if (delta.x === 0 && delta.y === 0) return;
  const n = points.length;
  let walked = 0;
  for (let step = 0; step < n; step++) {
    const i = fromStart ? step : n - 1 - step;
    if (step > 0) walked += dist(points[i]!, points[fromStart ? i - 1 : i + 1]!);
    const w = 1 - walked / reach;
    if (w <= 0) break;
    points[i] = { x: points[i]!.x + delta.x * w, y: points[i]!.y + delta.y * w };
  }
}

function fitPiece(points: readonly Point[], first: number, last: number, opts: ResolvedSketchOptions, tangents?: { t1: Point; t2: Point }): Piece {
  const a = points[first]!; const b = points[last]!;
  if (!tangents) {
    let worst = 0;
    for (let i = first + 1; i < last; i++) worst = Math.max(worst, segmentDistance(points[i]!, a, b));
    if (last - first < 2 || worst <= 1.5 * opts.tolerance) return { kind: 'line', from: a, to: b };
  }
  const reach = TANGENT_REACH * opts.unit;
  const t1 = tangents?.t1 ?? startTangent(points, first, last, reach);
  const t2 = tangents?.t2 ?? endTangent(points, first, last, reach);
  const cubics: Cubic[] = [];
  fitCubics(points, first, last, t1, t2, opts.tolerance, cubics);
  return { kind: 'cubics', cubics };
}

function fitFreehand(base: readonly Point[], corners: readonly number[], closed: boolean, opts: ResolvedSketchOptions, guides: KeylineGuides) {
  const { half, passes } = SMOOTHING_LEVELS[opts.smoothing]!;
  const snaps: SketchSnap[] = [];
  const pieces: Piece[] = [];
  let points: Point[];
  if (!closed) {
    const cuts = [0, ...corners, base.length - 1];
    points = base.map(p => ({ ...p }));
    for (let i = 1; i < cuts.length; i++) {
      const from = cuts[i - 1]!; const to = cuts[i]!;
      smoothOpen(base.slice(from, to + 1), half, passes).forEach((p, j) => { points[from + j] = p; });
    }
    // Snap the free ends, then bend the stroke near each end to meet them.
    let length = 0;
    for (let i = 1; i < points.length; i++) length += dist(points[i - 1]!, points[i]!);
    const reach = Math.min(length / 2, 3 * opts.unit);
    const start = snapPoint(points[0]!, 'start', opts, guides);
    const end = snapPoint(points[points.length - 1]!, 'end', opts, guides);
    if (start.snap) snaps.push(start.snap);
    if (end.snap) snaps.push(end.snap);
    warpEnd(points, sub(start.point, points[0]!), true, reach);
    warpEnd(points, sub(end.point, points[points.length - 1]!), false, reach);
    points[0] = start.point;
    points[points.length - 1] = end.point;
    for (let i = 1; i < cuts.length; i++) pieces.push(fitPiece(points, cuts[i - 1]!, cuts[i]!, opts));
  } else if (corners.length === 0) {
    // A smooth loop: smooth around the seam, fit once with the same tangent on both sides of the seam (G1 there too).
    const smoothed = smoothClosed(base, half, passes);
    points = [...smoothed, smoothed[0]!];
    const n = smoothed.length;
    const k = Math.min(2, Math.floor(n / 4));
    const t1 = unit(sub(smoothed[k % n]!, smoothed[(n - k) % n]!));
    pieces.push(fitPiece(points, 0, n, opts, { t1, t2: scale(t1, -1) }));
  } else {
    // Start at the first corner so every piece runs corner to corner.
    const n = base.length;
    const shift = corners[0]!;
    const rotated = [...base.slice(shift), ...base.slice(0, shift), base[shift]!];
    const cuts = [...corners.map(c => (c - shift + n) % n), n];
    points = rotated.map(p => ({ ...p }));
    for (let i = 1; i < cuts.length; i++) {
      const from = cuts[i - 1]!; const to = cuts[i]!;
      smoothOpen(rotated.slice(from, to + 1), half, passes).forEach((p, j) => { points[from + j] = p; });
    }
    for (let i = 1; i < cuts.length; i++) pieces.push(fitPiece(points, cuts[i - 1]!, cuts[i]!, opts));
  }
  const subpath = subpathOf(points[0]!, pieces, closed);
  return { node: pathNode(subpath, opts), subpath, snaps, flat: flatten(points[0]!, pieces) };
}

/** The fitted pieces as a dense polyline (12 points per cubic), for the deviation measure. */
function flatten(start: Point, pieces: readonly Piece[]): Point[] {
  const out: Point[] = [start];
  for (const piece of pieces) {
    if (piece.kind === 'line') out.push(piece.to);
    else for (const c of piece.cubics) for (let i = 1; i <= 12; i++) out.push(bezierPoint(c, i / 12));
  }
  return out;
}

/**
 * Largest distance from the input points to the fitted polyline. Both run along the stroke in the same order, so each
 * point is compared with a window of the fit around the previous match (wrapping for closed strokes).
 */
function deviation(points: readonly Point[], fit: readonly Point[], closed: boolean): number {
  const m = fit.length - 1;
  if (m < 1) return points.length > 0 && fit.length > 0 ? Math.max(...points.map(p => dist(p, fit[0]!))) : 0;
  const window = 48;
  let at = 0; let worst = 0;
  for (const p of points) {
    let best = Infinity; let bestIndex = at;
    for (let o = -window; o <= window; o++) {
      let i = at + o;
      if (closed) i = ((i % m) + m) % m; else if (i < 0 || i >= m) continue;
      const d = segmentDistance(p, fit[i]!, fit[i + 1]!);
      if (d < best) { best = d; bestIndex = i; }
    }
    at = bestIndex;
    if (best > worst) worst = best;
  }
  return worst;
}

// ---------------------------------------------------------------------------------------------------------- recognition

interface Scored { kind: ShapeKind; fit: ShapeFit; confidence: number; error: number; score: number }

function recognise(points: readonly Point[], corners: readonly number[], closed: boolean, opts: ResolvedSketchOptions, guides: KeylineGuides) {
  const size = shapeSize(points);
  const u = opts.unit;
  const angleTolerance = opts.straighten.angleTolerance;
  const fits: ShapeFit[] = [];
  if (!closed) {
    const line = fitLine(points);
    if (line) fits.push(line);
    if (corners.length === 0) { const arc = fitArc(points); if (arc) fits.push(arc); }
    else { const polyline = fitPolyline(points, corners, 0.35 * u, angleTolerance); if (polyline) fits.push(polyline); }
  } else {
    fits.push(...fitEllipses(points, angleTolerance));
    const polygonTolerance = Math.max(0.4 * u, 0.04 * size);
    const outline = rdpClosedIndices(points, polygonTolerance).map(i => points[i]!);
    const rect = fitRect(points, outline, opts.style.cornerRadius, angleTolerance);
    if (rect) fits.push(rect);
    const polygon = fitPolygon(points, corners, polygonTolerance, 1.5 * CORNER_SUPPORT * u, angleTolerance);
    // A quadrilateral with right angles is the rectangle candidate's job (a free quad always fits a little better).
    if (polygon && !(rect && isRightQuad(polygon.vertices))) fits.push(polygon);
  }
  const scored: Scored[] = fits.map(fit => {
    const confidence = confidenceOf(fit, size);
    return { kind: fit.kind, fit, confidence, error: fit.error, score: (1 - confidence) * COMPLEXITY[fit.kind] };
  }).sort((a, b) => (a.score - b.score) || (COMPLEXITY[a.kind] - COMPLEXITY[b.kind]));
  const candidates = scored.map(s => ({ kind: s.kind, confidence: round4(s.confidence), error: round4(s.error) }));
  const allowed = (s: Scored): boolean => {
    const asShape = opts.shapes.enabled && opts.shapes.kinds.includes(s.kind) && s.confidence >= opts.shapes.threshold;
    if (s.kind === 'line') return asShape || (opts.straighten.enabled && s.confidence >= opts.straighten.threshold);
    return asShape;
  };
  const chosen = scored.find(s => s.confidence > 0 && allowed(s));
  if (!chosen) return { candidates, recognized: null, snaps: [] as SketchSnap[] };
  const snaps: SketchSnap[] = [];
  const node = buildShape(chosen.fit, opts, guides, snaps);
  const recognized: SketchRecognition = { kind: chosen.kind, confidence: round4(chosen.confidence), error: round4(chosen.error), node };
  return { candidates, recognized, snaps };
}

/** Four vertices whose every corner is within about 10° of a right angle. */
function isRightQuad(vertices: readonly Point[]): boolean {
  if (vertices.length !== 4) return false;
  return vertices.every((p, i) => {
    const a = unit(sub(vertices[(i + 3) % 4]!, p)); const b = unit(sub(vertices[(i + 1) % 4]!, p));
    return Math.abs(a.x * b.x + a.y * b.y) < 0.17;
  });
}

const round4 = (value: number): number => Number.isFinite(value) ? Math.round(value * 10000) / 10000 : value;

function buildShape(fit: ShapeFit, opts: ResolvedSketchOptions, guides: KeylineGuides, snaps: SketchSnap[]): SketchNode {
  const grid = opts.snap.grid;
  switch (fit.kind) {
    case 'line': return buildLine(fit.a, fit.b, fit.dir, opts, guides, snaps);
    case 'arc': {
      let { centre, r } = fit;
      if (grid.enabled) {
        const c = { x: snapValue(centre.x, grid.step), y: snapValue(centre.y, grid.step) };
        const radius = Math.max(grid.step / 2, snapValue(r, grid.step / 2));
        snaps.push({ at: 'shape', target: 'grid', from: centre, to: c });
        centre = c; r = radius;
      }
      const on = (p: Point): Point => add(centre, scale(unit(sub(p, fit.centre)), r));
      const cubics = arcCubics(centre, r, on(fit.start), on(fit.mid), on(fit.end));
      return pathNode(subpathOf(cubics[0]!.p0, [{ kind: 'cubics', cubics }], false), opts);
    }
    case 'polyline': case 'triangle': case 'polygon': {
      const last = fit.vertices.length - 1;
      const vertices = fit.vertices.map((p, i) => {
        const end = !fit.closed && (i === 0 || i === last);
        const s = snapPoint(p, end ? (i === 0 ? 'start' : 'end') : 'shape', opts, guides, end ? 'end' : 'vertex');
        if (s.snap && s.snap.target !== 'grid') snaps.push(s.snap);
        return s.point;
      });
      if (grid.enabled) snaps.push({ at: 'shape', target: 'grid', from: fit.vertices[0]!, to: vertices[0]! });
      const distinct = vertices.every((p, i) => i === 0 || dist(p, vertices[i - 1]!) > 0);
      return polylineNode(distinct ? vertices : fit.vertices, fit.closed, opts);
    }
    case 'circle': case 'ellipse': {
      if (fit.kind === 'circle' && opts.snap.guides.enabled) {
        const keyline = guides.circles.find(c => dist(fit.centre, { x: c.cx, y: c.cy }) <= opts.snap.guides.radius && Math.abs(fit.rx - c.r) <= opts.snap.guides.radius);
        if (keyline) {
          snaps.push({ at: 'shape', target: 'guide', guide: keyline.id, from: fit.centre, to: { x: keyline.cx, y: keyline.cy } });
          return ellipseNode(keyline.cx, keyline.cy, keyline.r, keyline.r, opts);
        }
      }
      if (fit.aligned) {
        const box = snapBox(fit.centre.x - fit.rx, fit.centre.y - fit.ry, fit.centre.x + fit.rx, fit.centre.y + fit.ry, opts, guides, snaps, fit.centre, false);
        let rx = (box.x1 - box.x0) / 2; let ry = (box.y1 - box.y0) / 2;
        if (fit.kind === 'circle') { const r = (rx + ry) / 2; rx = r; ry = r; }
        return ellipseNode((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, rx, ry, opts);
      }
      const centre = snapCentre(fit.centre, opts, snaps);
      return ellipseNode(0, 0, fit.rx, fit.ry, opts, rotation(fit.dir, centre));
    }
    case 'rect': case 'roundedRect': {
      if (fit.aligned) {
        const box = snapBox(fit.centre.x - fit.hw, fit.centre.y - fit.hh, fit.centre.x + fit.hw, fit.centre.y + fit.hh, opts, guides, snaps, fit.centre, true);
        const radius = Math.min(fit.radius, (box.x1 - box.x0) / 2, (box.y1 - box.y0) / 2);
        return rectNode(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0, radius, opts);
      }
      const centre = snapCentre(fit.centre, opts, snaps);
      const transform: MatrixV1 = rotation(fit.dir, centre);
      return rectNode(-fit.hw, -fit.hh, 2 * fit.hw, 2 * fit.hh, fit.radius, opts, transform);
    }
  }
}

function snapCentre(centre: Point, opts: ResolvedSketchOptions, snaps: SketchSnap[]): Point {
  if (!opts.snap.grid.enabled) return centre;
  const to = { x: snapValue(centre.x, opts.snap.grid.step), y: snapValue(centre.y, opts.snap.grid.step) };
  snaps.push({ at: 'shape', target: 'grid', from: centre, to });
  return to;
}

/** Snap an axis-aligned box: to a keyline rectangle whose four edges are all within the guide radius, else edge by edge to the grid. */
function snapBox(x0: number, y0: number, x1: number, y1: number, opts: ResolvedSketchOptions, guides: KeylineGuides, snaps: SketchSnap[], centre: Point,
  rects: boolean): { x0: number; y0: number; x1: number; y1: number } {
  const radius = opts.snap.guides.radius;
  if (rects && opts.snap.guides.enabled) {
    const keyline = guides.rects.find(r => Math.abs(r.x - x0) <= radius && Math.abs(r.y - y0) <= radius
      && Math.abs(r.x + r.width - x1) <= radius && Math.abs(r.y + r.height - y1) <= radius);
    if (keyline) {
      snaps.push({ at: 'shape', target: 'guide', guide: keyline.id, from: centre, to: { x: keyline.x + keyline.width / 2, y: keyline.y + keyline.height / 2 } });
      return { x0: keyline.x, y0: keyline.y, x1: keyline.x + keyline.width, y1: keyline.y + keyline.height };
    }
  }
  if (!opts.snap.grid.enabled) return { x0, y0, x1, y1 };
  const step = opts.snap.grid.step;
  const box = { x0: snapValue(x0, step), y0: snapValue(y0, step), x1: snapValue(x1, step), y1: snapValue(y1, step) };
  if (box.x1 <= box.x0 || box.y1 <= box.y0) return { x0, y0, x1, y1 };
  snaps.push({ at: 'shape', target: 'grid', from: centre, to: { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 } });
  return box;
}

/**
 * A straightened line: optionally turned to the nearest of 0°, 45° or 90° about its midpoint, then the start snapped, then the
 * end placed along the snapped direction with its free coordinate on the grid. A stroke end within the endpoint radius of the
 * end still wins (the join matters more than the angle).
 */
function buildLine(a: Point, b: Point, dir: Point, opts: ResolvedSketchOptions, guides: KeylineGuides, snaps: SketchSnap[]): SketchNode {
  const length = dist(a, b);
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const angle = opts.straighten.angleSnap ? snapDirection(dir, opts.straighten.angleTolerance, true) : { dir, snapped: null };
  const d = angle.dir;
  const start0 = { x: mid.x - (d.x * length) / 2, y: mid.y - (d.y * length) / 2 };
  const end0 = { x: mid.x + (d.x * length) / 2, y: mid.y + (d.y * length) / 2 };
  const start = snapPoint(start0, 'start', opts, guides);
  if (start.snap) snaps.push(start.snap);
  const s = start.point;
  let e: Point;
  const freeEnd = { x: s.x + d.x * length, y: s.y + d.y * length };
  const joined = opts.snap.endpoints.enabled ? snapPoint(angle.snapped ? freeEnd : end0, 'end', { ...opts, snap: { ...opts.snap, guides: { ...opts.snap.guides, enabled: false }, grid: { ...opts.snap.grid, enabled: false } } }, guides) : null;
  if (joined?.snap) {
    snaps.push(joined.snap);
    e = joined.point;
  } else if (angle.snapped) {
    snaps.push({ at: 'direction', target: 'angle', from: sub(b, a), to: d });
    const step = opts.snap.grid.step;
    const grid = opts.snap.grid.enabled;
    if (angle.snapped === 'horizontal') e = { x: grid ? snapValue(freeEnd.x, step) : freeEnd.x, y: s.y };
    else if (angle.snapped === 'vertical') e = { x: s.x, y: grid ? snapValue(freeEnd.y, step) : freeEnd.y };
    else {
      const t = grid ? snapValue(freeEnd.x - s.x, step) : freeEnd.x - s.x;
      e = { x: s.x + t, y: s.y + t * (d.x * d.y < 0 ? -1 : 1) };
    }
    if (dist(e, s) === 0) e = freeEnd;
    if (grid) snaps.push({ at: 'end', target: 'grid', from: freeEnd, to: e });
  } else {
    const end = snapPoint(end0, 'end', opts, guides);
    if (end.snap) snaps.push(end.snap);
    e = end.point;
  }
  if (dist(s, e) === 0) return lineNode(a, b, opts);
  return lineNode(s, e, opts);
}
