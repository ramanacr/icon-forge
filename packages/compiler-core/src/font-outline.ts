import { instantiateComponentNodes, quantize, resolveVariantNodes, type IconV1, type MatrixV1, type PathDataV1,
  type ProjectV1, type SceneNodeV1, type StrokeV1, type SubpathV1 } from '@iconforge/project-model';
import { fillPath, strokePathOf, transformPath } from '@iconforge/geometry';

/**
 * WU-30 font outline stage (COMPILER_EXPORTS "Outline stage", ADR-022). Structural port implemented by
 * `@iconforge/outline` (`WasmOutlineEngine`), so compiler-core never loads WASM itself.
 */
export interface OutlinePort {
  readonly wasmSha256: string;
  outline(path: PathDataV1, stroke: Omit<StrokeV1, 'paint'>, fills?: PathDataV1, fillRule?: 'nonzero' | 'evenodd'):
    { path: PathDataV1 | null; diagnostics: { code: string; severity: 'error' | 'info' }[] };
}

export type FontFlavour = 'cff' | 'glyf';
export interface FontOutlineDiagnostic {
  code: string;
  severity: 'error' | 'info';
  /** Glyph label (`icon` or `icon-variant`). */
  path: string;
  nodeId?: string;
  message: string;
}
export interface FontOutlineOptions { variantId?: string; label?: string; mergeLayers?: boolean; flavour?: FontFlavour }
export interface FontOutlineResult { path: PathDataV1; diagnostics: FontOutlineDiagnostic[] }

const IDENTITY: MatrixV1 = [1, 0, 0, 1, 0, 0];
/** Stroke spec for engine calls that only union/normalize fills (no stroke paths are passed). */
const FILL_ONLY = { width: 1, cap: 'butt', join: 'miter', miterLimit: 4 } as const;

function compose([a, b, c, d, e, f]: MatrixV1, [g, h, i, j, k, l]: MatrixV1): MatrixV1 {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

function points(subpath: SubpathV1): [number, number][] {
  return [subpath.start, ...subpath.segments.map(segment => segment.to)];
}

/** Shoelace area over on-curve points (outline-engine output is polygonal). */
export function contourArea(subpath: SubpathV1): number {
  const list = points(subpath);
  let total = 0;
  for (let index = 0; index < list.length; index++) {
    const [x1, y1] = list[index]!;
    const [x2, y2] = list[(index + 1) % list.length]!;
    total += x1 * y2 - x2 * y1;
  }
  return total / 2;
}

function inside([px, py]: [number, number], polygon: [number, number][]): boolean {
  let result = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const [xi, yi] = polygon[index]!;
    const [xj, yj] = polygon[previous]!;
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) result = !result;
  }
  return result;
}

function reverse(subpath: SubpathV1): SubpathV1 {
  const list = points(subpath);
  const segments: SubpathV1['segments'] = [];
  for (let index = subpath.segments.length - 1; index >= 0; index--) {
    const segment = subpath.segments[index]!;
    const to = list[index]!;
    segments.push(segment.k === 'L' ? { k: 'L', to } : segment.k === 'Q' ? { k: 'Q', c: segment.c, to }
      : { k: 'C', c1: segment.c2, c2: segment.c1, to });
  }
  return { start: list[list.length - 1]!, segments, closed: true };
}

/**
 * Winding normalization (stage 3) for non-overlapping contours in viewBox (y-down) coordinates: nesting depth by
 * even-odd containment of an edge midpoint; outer contours (even depth) counter-clockwise in font (y-up) space for
 * CFF and clockwise for TrueType `glyf`, holes opposite.
 */
export function normalizeWinding(path: PathDataV1, flavour: FontFlavour): PathDataV1 {
  const polygons = path.map(points);
  return path.map((subpath, index) => {
    const [a, b] = [polygons[index]![0]!, polygons[index]![1] ?? polygons[index]![0]!];
    const sample: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    let depth = 0;
    polygons.forEach((polygon, other) => { if (other !== index && inside(sample, polygon)) depth++; });
    const outer = depth % 2 === 0;
    // y-down area < 0 ⇔ counter-clockwise once flipped to y-up font space.
    const wantNegative = (flavour === 'cff') === outer;
    const area = contourArea(subpath);
    return (area < 0) === wantNegative || area === 0 ? subpath : reverse(subpath);
  });
}

/** Map the outline engine's message codes to the font diagnostics (CE stage 1). */
function engineDiagnostics(diagnostics: { code: string; severity: 'error' | 'info' }[], label: string,
  nodeId: string | undefined): FontOutlineDiagnostic[] {
  return diagnostics.map(item => ({ code: item.code, severity: item.severity, path: label,
    ...(nodeId ? { nodeId } : {}),
    message: item.code === 'font.dash-unsupported' ? 'Dashed strokes cannot be represented in a font glyph'
      : item.code === 'font.degenerate-contour' ? 'Contours below the quantum area were dropped' : `Outline engine: ${item.code}` }));
}

/**
 * Convert one icon (or variant) to filled glyph contours in viewBox coordinates: variants and component instances
 * are expanded, strokes are outlined by the engine (stage 1), each fill's rule is resolved to nonzero contours,
 * everything is unioned (stage 2), winding is normalized for `flavour` (stage 3) and degenerate contours are dropped
 * with an info diagnostic (stage 4). Font-unit mapping (stage 5) happens in the font compiler. Any error diagnostic
 * means the glyph must not be compiled. Deterministic: only arithmetic, quantization and the pinned WASM engine.
 */
export function outlineIconForFont(project: ProjectV1, icon: IconV1, engine: OutlinePort,
  options: FontOutlineOptions = {}): FontOutlineResult {
  const label = options.label ?? icon.name;
  const diagnostics: FontOutlineDiagnostic[] = [];
  const contours: PathDataV1 = [];
  const add = (path: PathDataV1 | null): void => { if (path) contours.push(...path.filter(subpath => subpath.segments.length >= 2)); };
  const error = (code: string, nodeId: string, message: string): void => {
    diagnostics.push({ code, severity: 'error', path: label, nodeId, message });
  };
  const visit = (nodes: SceneNodeV1[], matrix: MatrixV1, layered: boolean, depth: number): void => {
    if (depth > 64) throw new TypeError('font.outline.depth');
    for (const node of nodes) {
      if (!node.visible) continue;
      const transform = node.transform ? compose(matrix, node.transform) : matrix;
      const translucent = layered || node.role === 'secondary' || (node.opacity !== undefined && node.opacity < 1);
      if (translucent && !layered && !options.mergeLayers) {
        error('font.duotone-unsupported', node.id,
          'Opacity and duotone secondary layers cannot be represented in a monochrome glyph; set mergeLayers to merge them');
        continue;
      }
      if (node.type === 'group') { visit(node.children, transform, translucent, depth + 1); continue; }
      if (node.type === 'instance') { visit(instantiateComponentNodes(project, node), transform, translucent, depth + 1); continue; }
      const place = (path: PathDataV1): PathDataV1 => transform === IDENTITY ? path : transformPath(path, transform);
      if ('fill' in node && node.fill && node.fill.kind !== 'none') {
        const shape = fillPath(node);
        if (shape.path.length) {
          const result = engine.outline([], FILL_ONLY, place(shape.path), shape.fillRule);
          diagnostics.push(...engineDiagnostics(result.diagnostics, label, node.id));
          add(result.path);
        }
      }
      if (node.stroke && node.stroke.paint.kind !== 'none' && node.stroke.width > 0) {
        if (node.stroke.dash?.length) {
          error('font.dash-unsupported', node.id, 'Dashed strokes cannot be represented in a font glyph');
          continue;
        }
        const centre = strokePathOf(node);
        if (!centre?.length) continue;
        const { paint: _paint, ...style } = node.stroke;
        const result = engine.outline(centre, style);
        diagnostics.push(...engineDiagnostics(result.diagnostics, label, node.id));
        add(result.path ? place(result.path) : null);
      }
    }
  };
  visit(resolveVariantNodes(icon, options.variantId), IDENTITY, false, 0);
  if (diagnostics.some(item => item.severity === 'error')) return { path: [], diagnostics };
  let path: PathDataV1 = [];
  if (contours.length) {
    const result = engine.outline([], FILL_ONLY, contours, 'nonzero');
    const merged = engineDiagnostics(result.diagnostics, label, undefined);
    for (const item of merged) {
      if (!diagnostics.some(existing => existing.code === item.code && existing.nodeId === undefined)) diagnostics.push(item);
    }
    if (!result.path) return { path: [], diagnostics };
    path = result.path.map(subpath => ({ ...subpath,
      start: [quantize(subpath.start[0]), quantize(subpath.start[1])] as [number, number] }));
  }
  if (!path.length) {
    diagnostics.push({ code: 'font.empty-glyph', severity: 'info', path: label, message: 'The glyph has no filled contours' });
  }
  return { path: normalizeWinding(path, options.flavour ?? 'cff'), diagnostics };
}
