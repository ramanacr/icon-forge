// Test and evaluation helpers for @iconforge/sketch (ADR-037): run the recordings, flatten node data to polylines for
// deviation checks, put the nodes into a real project through `node.add`, and draw evaluation tiles.
import { ProjectDispatcher } from '../../../packages/application/src/dispatcher.js';
import { serializeIconSvg } from '../../../packages/export-svg/src/index.js';
import type { IconV1, ProjectV1, SceneNodeV1 } from '../../../packages/project-model/src/index.js';
import { fitStroke, keylineGuides, resolveSketchOptions, strokeEndpoints, type Point, type SketchNode, type SketchOptions, type SketchResult } from '../../../packages/sketch/src/index.js';
import { cosPoly, sinPoly, type Recording } from '../../../packages/sketch/src/test-recordings.js';

export const uid = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const base = { commandVersion: '1.0' as const, projectId: uid(1), issuedAt: '2026-12-14T00:00:00Z', actor: { kind: 'user' as const } };

/** Fit a recording's strokes in order; each later stroke may join the free ends of the earlier ones. */
export function runRecording(recording: Recording, options: SketchOptions = {}): SketchResult[] {
  const results: SketchResult[] = [];
  for (const stroke of recording.strokes) {
    const points = strokeEndpoints(results.map(r => r.node));
    const result = fitStroke(stroke, { ...options, snap: { ...options.snap, endpoints: { ...options.snap?.endpoints, points } } });
    if (!result) throw new Error(`${recording.name}: no result`);
    results.push(result);
  }
  return results;
}

function cubicPoints(p0: Point, p1: Point, p2: Point, p3: Point, out: Point[]): void {
  for (let i = 1; i <= 16; i++) {
    const t = i / 16; const mt = 1 - t;
    out.push({ x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y });
  }
}

/** A node's outline as a dense polyline in icon units (transforms applied). */
export function flattenNode(node: SketchNode): Point[] {
  const out: Point[] = [];
  const apply = (p: Point): Point => {
    if (!node.transform) return p;
    const [a, b, c, d, e, f] = node.transform;
    return { x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f };
  };
  switch (node.type) {
    case 'path':
      for (const sub of node.path) {
        let at = { x: sub.start[0], y: sub.start[1] };
        out.push(at);
        for (const s of sub.segments) {
          const to = { x: s.to[0], y: s.to[1] };
          if (s.k === 'L') out.push(to);
          else if (s.k === 'C') cubicPoints(at, { x: s.c1[0], y: s.c1[1] }, { x: s.c2[0], y: s.c2[1] }, to, out);
          else cubicPoints(at, { x: at.x + (2 / 3) * (s.c[0] - at.x), y: at.y + (2 / 3) * (s.c[1] - at.y) },
            { x: to.x + (2 / 3) * (s.c[0] - to.x), y: to.y + (2 / 3) * (s.c[1] - to.y) }, to, out);
          at = to;
        }
        if (sub.closed) out.push({ x: sub.start[0], y: sub.start[1] });
      }
      break;
    case 'line': out.push({ x: node.x1, y: node.y1 }, { x: node.x2, y: node.y2 }); break;
    case 'polyline':
      for (let i = 0; i < node.points.length; i += 2) out.push({ x: node.points[i]!, y: node.points[i + 1]! });
      if (node.closed) out.push({ x: node.points[0]!, y: node.points[1]! });
      break;
    case 'ellipse':
      for (let i = 0; i <= 128; i++) { const a = (i / 128) * 2 * Math.PI; out.push({ x: node.cx + node.rx * cosPoly(a), y: node.cy + node.ry * sinPoly(a) }); }
      break;
    case 'rect': {
      const { x, y, width: w, height: h, rx: r } = node;
      const arc = (cx: number, cy: number, from: number): void => {
        for (let i = 0; i <= 8; i++) { const a = from + (Math.PI / 2) * (i / 8); out.push({ x: cx + r * cosPoly(a), y: cy + r * sinPoly(a) }); }
      };
      arc(x + w - r, y + r, -Math.PI / 2); arc(x + w - r, y + h - r, 0); arc(x + r, y + h - r, Math.PI / 2); arc(x + r, y + r, Math.PI);
      out.push(out[0]!);
      break;
    }
  }
  return out.map(apply);
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x; const dy = b.y - a.y; const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const ex = a.x + dx * t - p.x; const ey = a.y + dy * t - p.y;
  return Math.sqrt(ex * ex + ey * ey);
}

/** Largest distance from any input sample to the node's outline (brute force). */
export function maxDeviationFrom(samples: readonly Point[], node: SketchNode): number {
  const line = flattenNode(node);
  let worst = 0;
  for (const p of samples) {
    let best = Infinity;
    for (let i = 1; i < line.length; i++) best = Math.min(best, segmentDistance(p, line[i - 1]!, line[i]!));
    if (line.length === 1) best = Math.hypot(p.x - line[0]!.x, p.y - line[0]!.y);
    worst = Math.max(worst, best);
  }
  return worst;
}

/** A project with one icon per recording, each node inserted with `node.add` (the D2 route), in a 24-unit outline set. */
export function projectWith(icons: { name: string; nodes: SketchNode[] }[], designSystem?: Partial<ProjectV1['designSystem']>): { project: ProjectV1; dispatcher: ProjectDispatcher; icons: IconV1[] } {
  const dispatcher = new ProjectDispatcher();
  let n = 0x10;
  dispatcher.dispatch({ ...base, commandId: uid(n++), type: 'project.create', payload: { id: uid(1), name: 'Sketch' } });
  if (designSystem) dispatcher.dispatch({ ...base, commandId: uid(n++), type: 'project.updateDesignSystem', payload: { patch: designSystem } });
  let next = 0x1000;
  for (const entry of icons) {
    const iconId = uid(next++);
    const icon: IconV1 = { id: iconId, name: entry.name, aliases: [], tags: [], viewBox: [0, 0, 24, 24], nodes: [], variants: [],
      accessibility: { kind: 'decorative' }, provenanceIds: [] };
    dispatcher.dispatch({ ...base, commandId: uid(n++), type: 'icon.add', payload: { icon } });
    entry.nodes.forEach((data, index) => {
      const node = { id: uid(next++), ...data } as SceneNodeV1;
      dispatcher.dispatch({ ...base, commandId: uid(n++), type: 'node.add', payload: { iconId, index, node } });
    });
  }
  const project = dispatcher.project!;
  return { project, dispatcher, icons: project.icons };
}

export function iconSvg(project: ProjectV1, icon: IconV1): string {
  return serializeIconSvg(project, icon, { precision: 3, sizeAttrs: false, paintMode: 'currentColor', metadata: false });
}

const fmt = (v: number): string => String(Math.round(v * 1000) / 1000);

/** One node as SVG markup (test tiles only). */
export function nodeMarkup(node: SketchNode, stroke: string, fill: string, width: number, opacity = 1): string {
  const transform = node.transform ? ` transform="matrix(${node.transform.map(fmt).join(' ')})"` : '';
  const paintFill = 'fill' in node && node.fill && node.fill.kind !== 'none' ? fill : 'none';
  const paintStroke = node.stroke ? stroke : 'none';
  const common = `${transform} fill="${paintFill}" stroke="${paintStroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}"`;
  switch (node.type) {
    case 'path': {
      const d = node.path.map(sub => `M${sub.start.map(fmt).join(' ')}${sub.segments.map(s => s.k === 'L' ? `L${s.to.map(fmt).join(' ')}`
        : s.k === 'C' ? `C${[...s.c1, ...s.c2, ...s.to].map(fmt).join(' ')}` : `Q${[...s.c, ...s.to].map(fmt).join(' ')}`).join('')}${sub.closed ? 'Z' : ''}`).join('');
      return `<path d="${d}"${common}/>`;
    }
    case 'line': return `<line x1="${fmt(node.x1)}" y1="${fmt(node.y1)}" x2="${fmt(node.x2)}" y2="${fmt(node.y2)}"${common}/>`;
    case 'polyline': return `<${node.closed ? 'polygon' : 'polyline'} points="${node.points.map(fmt).join(' ')}"${common}/>`;
    case 'ellipse': return `<ellipse cx="${fmt(node.cx)}" cy="${fmt(node.cy)}" rx="${fmt(node.rx)}" ry="${fmt(node.ry)}"${common}/>`;
    case 'rect': return `<rect x="${fmt(node.x)}" y="${fmt(node.y)}" width="${fmt(node.width)}" height="${fmt(node.height)}" rx="${fmt(node.rx)}"${common}/>`;
  }
}

/** The on-curve nodes of a node (path anchors, polyline vertices, line ends), for the evaluation dots. */
function anchors(node: SketchNode): Point[] {
  if (node.type === 'path') return node.path.flatMap(sub => [{ x: sub.start[0], y: sub.start[1] }, ...sub.segments.map(s => ({ x: s.to[0], y: s.to[1] }))]);
  if (node.type === 'line') return [{ x: node.x1, y: node.y1 }, { x: node.x2, y: node.y2 }];
  if (node.type === 'polyline') { const out: Point[] = []; for (let i = 0; i < node.points.length; i += 2) out.push({ x: node.points[i]!, y: node.points[i + 1]! }); return out; }
  return [];
}

/** A 24-unit evaluation tile: keylines (light blue), raw samples (grey), fitted nodes (black), anchors (orange). */
export function tile(recording: Recording, nodes: SketchNode[], x: number, y: number): string {
  const guides = keylineGuides(24, undefined, 2);
  const parts: string[] = [`<g transform="translate(${x} ${y})">`, '<rect width="24" height="24" fill="#ffffff" stroke="#d0d0d0" stroke-width="0.05"/>'];
  const g = 'fill="none" stroke="#9cc3e6" stroke-width="0.06"';
  for (const r of guides.rects) parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" rx="${r.rx}" ${g}/>`);
  for (const c of guides.circles) parts.push(`<circle cx="${c.cx}" cy="${c.cy}" r="${c.r}" ${g}/>`);
  for (const l of guides.lines) parts.push(`<line x1="${l.x1}" y1="${l.y1}" x2="${l.x2}" y2="${l.y2}" ${g}/>`);
  for (const stroke of recording.strokes) {
    parts.push(`<polyline points="${stroke.map(s => `${fmt(s.x)},${fmt(s.y)}`).join(' ')}" fill="none" stroke="#9a9a9a" stroke-width="0.9" stroke-linecap="round" stroke-linejoin="round"/>`);
  }
  const width = resolveSketchOptions().style.stroke.width;
  for (const node of nodes) parts.push(nodeMarkup(node, '#000000', '#000000', width, 0.72));
  for (const node of nodes) for (const p of anchors(node)) parts.push(`<circle cx="${fmt(p.x)}" cy="${fmt(p.y)}" r="0.32" fill="#f08a00"/>`);
  parts.push('</g>');
  return parts.join('');
}
