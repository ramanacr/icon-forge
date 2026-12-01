import { quantize, type IconV1, type MatrixV1, type SceneNodeV1, type StrokeV1 } from '@iconforge/project-model';
import { paintedExtent } from './viewport.js';

/** The project canvas an import is fitted to: the set grid and its safe area (the "set padding"). */
export interface CanvasFit {
  width: number;
  height: number;
  safeArea: { top: number; right: number; bottom: number; left: number };
}

export interface CanvasFitResult {
  viewBox: IconV1['viewBox'];
  nodes: SceneNodeV1[];
  /** The uniform scale that was applied. */
  scale: number;
  /** True when the art would have crossed the safe area and the scale was reduced (and the art centred) to keep it inside. */
  insideSafeArea: boolean;
  from: [number, number];
}

const EPSILON = 1e-6;

function scaleStroke(stroke: StrokeV1, scale: number): StrokeV1 {
  return { ...stroke, width: quantize(stroke.width * scale),
    ...(stroke.dash ? { dash: stroke.dash.map(value => quantize(value * scale)) } : {}) };
}

/**
 * Bake a uniform scale and a translation into a scene. For a node with its own transform `M`, the scaled world map is
 * `T * S * M = (S M S^-1) * S`, so the geometry stays in the node's local space, the linear part of `M` is unchanged and
 * only its translation scales (plus the shift at the top). Without a transform, a leaf takes the shift in its geometry
 * and a group passes it on to its children. Stroke widths and dashes scale with the geometry, so the picture is the same
 * at the new size.
 */
function fitNode(node: SceneNodeV1, scale: number, shift: [number, number]): SceneNodeV1 {
  const transform = (): { transform?: MatrixV1 } => {
    if (!node.transform) return {};
    const [a, b, c, d, e, f] = node.transform;
    return { transform: [a, b, c, d, quantize(e * scale + shift[0]), quantize(f * scale + shift[1])] };
  };
  const moved: [number, number] = node.transform ? [0, 0] : shift;
  const { transform: _own, ...rest } = node;
  const base = { ...rest, ...transform() } as SceneNodeV1;
  const x = (value: number): number => quantize(value * scale + moved[0]);
  const y = (value: number): number => quantize(value * scale + moved[1]);
  const stroke = (value: StrokeV1 | undefined): { stroke?: StrokeV1 } => value ? { stroke: scaleStroke(value, scale) } : {};
  switch (node.type) {
    case 'group':
      return { ...base, type: 'group', children: node.children.map(child => fitNode(child, scale, moved)) };
    case 'rect': {
      const width = quantize(node.width * scale);
      const height = quantize(node.height * scale);
      const rx = quantize(node.rx * scale);
      const ry = quantize(node.ry * scale);
      return { ...base, type: 'rect', x: x(node.x), y: y(node.y), width, height,
        rx: rx > width / 2 ? Math.floor(width * 500) / 1000 : rx, ry: ry > height / 2 ? Math.floor(height * 500) / 1000 : ry,
        ...(node.fill ? { fill: node.fill } : {}), ...stroke(node.stroke) } as SceneNodeV1;
    }
    case 'ellipse':
      return { ...base, type: 'ellipse', cx: x(node.cx), cy: y(node.cy), rx: quantize(node.rx * scale), ry: quantize(node.ry * scale),
        ...(node.fill ? { fill: node.fill } : {}), ...stroke(node.stroke) } as SceneNodeV1;
    case 'line':
      return { ...base, type: 'line', x1: x(node.x1), y1: y(node.y1), x2: x(node.x2), y2: y(node.y2),
        stroke: scaleStroke(node.stroke, scale) } as SceneNodeV1;
    case 'polyline':
      return { ...base, type: 'polyline', closed: node.closed,
        points: node.points.map((value, index) => index % 2 === 0 ? x(value) : y(value)),
        ...(node.fill ? { fill: node.fill } : {}), ...stroke(node.stroke) } as SceneNodeV1;
    case 'path': {
      const point = (p: [number, number]): [number, number] => [x(p[0]), y(p[1])];
      return { ...base, type: 'path', fillRule: node.fillRule,
        path: node.path.map(subpath => ({ start: point(subpath.start), closed: subpath.closed,
          segments: subpath.segments.map(segment => segment.k === 'L' ? { k: 'L' as const, to: point(segment.to) }
            : segment.k === 'Q' ? { k: 'Q' as const, c: point(segment.c), to: point(segment.to) }
              : { k: 'C' as const, c1: point(segment.c1), c2: point(segment.c2), to: point(segment.to) }) })),
        ...(node.fill ? { fill: node.fill } : {}), ...stroke(node.stroke) } as SceneNodeV1;
    }
    default:
      return base;
  }
}

/**
 * Fit imported art to the project canvas: the source viewBox is scaled uniformly to the largest size that fits the grid
 * and centred, so a 500 x 500 icon becomes a 24 x 24 icon with the same proportions. If the painted art would then cross
 * the safe area (the set padding), the scale is reduced just enough and the art centred in the safe area, so an
 * import never starts with a safe-area violation. All coordinates are quantized. Returns null when the viewBox already is
 * the canvas.
 */
export function fitToCanvas(viewBox: IconV1['viewBox'], nodes: readonly SceneNodeV1[], fit: CanvasFit): CanvasFitResult | null {
  const [vx, vy, vw, vh] = viewBox;
  if (vx === 0 && vy === 0 && vw === fit.width && vh === fit.height) return null;
  const target: IconV1['viewBox'] = [0, 0, fit.width, fit.height];
  let scale = Math.min(fit.width / vw, fit.height / vh);
  let shift: [number, number] = [(fit.width - vw * scale) / 2 - vx * scale, (fit.height - vh * scale) / 2 - vy * scale];
  let insideSafeArea = false;

  const extent = nodes.reduce<ReturnType<typeof paintedExtent>>((bounds, node) => {
    const next = paintedExtent(node);
    return !bounds ? next : !next ? bounds : { minX: Math.min(bounds.minX, next.minX), minY: Math.min(bounds.minY, next.minY),
      maxX: Math.max(bounds.maxX, next.maxX), maxY: Math.max(bounds.maxY, next.maxY) };
  }, null);
  if (extent) {
    const safe = { minX: fit.safeArea.left, minY: fit.safeArea.top,
      maxX: fit.width - fit.safeArea.right, maxY: fit.height - fit.safeArea.bottom };
    const painted = { minX: extent.minX * scale + shift[0], maxX: extent.maxX * scale + shift[0],
      minY: extent.minY * scale + shift[1], maxY: extent.maxY * scale + shift[1] };
    const crosses = painted.minX < safe.minX - EPSILON || painted.maxX > safe.maxX + EPSILON
      || painted.minY < safe.minY - EPSILON || painted.maxY > safe.maxY + EPSILON;
    const width = extent.maxX - extent.minX;
    const height = extent.maxY - extent.minY;
    if (crosses && safe.maxX > safe.minX && safe.maxY > safe.minY) {
      // Floor to six places so the quantized result cannot spill past the safe area.
      const limit = Math.min(scale, width > 0 ? (safe.maxX - safe.minX) / width : scale, height > 0 ? (safe.maxY - safe.minY) / height : scale);
      scale = Math.floor(limit * 1e6) / 1e6;
      shift = [(safe.minX + safe.maxX) / 2 - (extent.minX + extent.maxX) / 2 * scale,
        (safe.minY + safe.maxY) / 2 - (extent.minY + extent.maxY) / 2 * scale];
      insideSafeArea = true;
    }
  }
  if (!(scale > 0) || !Number.isFinite(scale)) return null;
  const quantizedShift: [number, number] = [quantize(shift[0]), quantize(shift[1])];
  return { viewBox: target, scale, insideSafeArea, from: [vw, vh],
    nodes: nodes.map(node => fitNode(node, scale, quantizedShift)) };
}
