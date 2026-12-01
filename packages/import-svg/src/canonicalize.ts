import { dHypot, dSinCosDegrees, dTanDegrees, quantize, quantizeMatrix, type IconV1, type MatrixV1, type PaintV1,
  type SceneNodeV1, type StrokeV1, type UUID } from '@iconforge/project-model';
import colorName from 'color-name';
import type { SvgElement } from './xml-reader.js';
import { canonicalizePathData } from './path-data.js';
import { atElement } from './xml-reader.js';
import { namedError } from './errors.js';
import { IDENTITY, multiply, paintedExtent, viewBoxMatrix } from './viewport.js';
import { fillPath, intersectAll, invert, transformPath, unionAll, type ClipRegion } from './clip.js';
import type { IGeometryEngine } from '@iconforge/geometry';
import { fitToCanvas, type CanvasFit } from './fit-canvas.js';

export interface CanonicalizeOptions {
  iconId: UUID;
  provenanceId: UUID;
  name: string;
  nextNodeId(): UUID;
  /** Accept `var(--if-<token>)` paints as design tokens (compiler export self-check only). */
  tokenPaint?: boolean;
  /**
   * Live SVG editor reconciliation: an element's `data-if-id` becomes its node id when it is listed here and not yet
   * used in this import. Any other value (unknown, repeated, copied from elsewhere) is ignored and gets a fresh id.
   */
  hintIds?: ReadonlySet<UUID> | undefined;
  /** Boolean engine for `clipPath` flattening; without one, any clip is rejected. */
  geometry?: IGeometryEngine | undefined;
  /**
   * Project canvas: when the source viewBox is not already this canvas the art is scaled uniformly, centred (and kept
   * inside the safe area) in the same import, with an `import.canvas-fitted` diagnostic. Omitted: the source viewBox is kept.
   */
  fit?: CanvasFit | undefined;
}

export interface CanonicalSvgImport {
  icon: IconV1;
  diagnostics: { code: string; severity: 'info' | 'warning'; message: string }[];
}

interface Style {
  fill: PaintV1;
  fillOpacity: number;
  fillRule: 'nonzero' | 'evenodd';
  stroke: PaintV1;
  strokeOpacity: number;
  strokeWidth: number;
  cap: StrokeV1['cap'];
  join: StrokeV1['join'];
  miterLimit: number;
  dash?: number[];
}

const COMMON = ['id', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-miterlimit', 'stroke-dasharray', 'fill-opacity', 'stroke-opacity', 'opacity', 'transform', 'fill-rule',
  'clip-path', 'clip-rule', 'data-if-id'];
const CLIP_SHAPES = new Set(['rect', 'circle', 'ellipse', 'polygon', 'polyline', 'path']);
const GEOMETRY: Record<string, string[]> = {
  svg: ['viewBox', 'width', 'height', 'x', 'y', 'preserveAspectRatio'], g: [],
  symbol: ['viewBox', 'preserveAspectRatio'], 'use-instance': ['x', 'y', 'width', 'height'], clipPath: ['clipPathUnits'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'], circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'], line: ['x1', 'y1', 'x2', 'y2'],
  polyline: ['points'], polygon: ['points'], path: ['d'],
};
const NUMBERS = /[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?/g;
const ROOT = ['viewBox', 'width', 'height', 'preserveAspectRatio'];

interface Viewport { width: number; height: number; diagonal: number }

function num(value: string | undefined, fallback = 0): number {
  return value === undefined ? fallback : quantize(Number(value));
}

function length(value: string | undefined, scale: number, fallback = 0): number {
  if (value === undefined) return fallback;
  if (!value.endsWith('%')) return num(value);
  const resolved = Number(value.slice(0, -1)) * scale / 100;
  if (!Number.isFinite(resolved) || Math.abs(resolved) > 1e6) throw new TypeError('import.coordinate-limit');
  return quantize(resolved);
}

function list(value: string): number[] {
  return [...value.matchAll(NUMBERS)].map(match => num(match[0]));
}

function rawList(value: string): number[] {
  return [...value.matchAll(NUMBERS)].map(match => Number(match[0]));
}

function functionalPaint(value: string): string | undefined {
  const match = /^(rgb|rgba|hsl|hsla)\((.*)\)$/i.exec(value);
  if (!match) return undefined;
  const functionName = match[1]!.toLowerCase();
  const body = match[2]!.trim();
  const comma = body.includes(',');
  if (comma && body.includes('/')) return undefined;
  const parts = comma ? body.split(',').map(part => part.trim())
    : body.replace('/', ' / ').trim().split(/\s+/);
  const alphaIndex = parts.indexOf('/');
  const channels = comma ? parts.slice(0, 3) : alphaIndex < 0 ? parts : parts.slice(0, alphaIndex);
  const alphaText = alphaIndex < 0 ? (comma ? parts[3] : undefined) : parts[alphaIndex + 1];
  if (channels.length !== 3 || (comma && parts.length !== (functionName.endsWith('a') ? 4 : 3))
    || (!comma && (alphaIndex < 0 ? parts.length !== 3 : alphaIndex !== 3 || parts.length !== 5))
    || (functionName.endsWith('a') && alphaText === undefined)) return undefined;
  const numeric = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/;
  const percentage = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)%$/;
  const unit = (text: string, percentOnly = false): number | undefined => {
    if (percentage.test(text)) return Number(text.slice(0, -1)) / 100;
    if (!percentOnly && numeric.test(text)) return Number(text);
    return undefined;
  };
  const alpha = alphaText === undefined ? 1 : unit(alphaText);
  if (alpha === undefined || alpha < 0 || alpha > 1) return undefined;
  let rgb: number[];
  if (functionName.startsWith('rgb')) {
    const percentChannels = channels.every(channel => percentage.test(channel));
    if (!percentChannels && !channels.every(channel => numeric.test(channel))) return undefined;
    rgb = channels.map(channel => Number(percentChannels ? channel.slice(0, -1) : channel));
    if (rgb.some(channel => channel < 0 || channel > (percentChannels ? 100 : 255))) return undefined;
    if (percentChannels) rgb = rgb.map(channel => channel * 255 / 100);
  } else {
    const hueText = channels[0]!.replace(/deg$/i, '');
    if (!numeric.test(hueText)) return undefined;
    const hue = Number(hueText);
    if (!Number.isFinite(hue)) return undefined;
    const saturation = unit(channels[1]!, true);
    const lightness = unit(channels[2]!, true);
    if (saturation === undefined || lightness === undefined || saturation < 0 || saturation > 1
      || lightness < 0 || lightness > 1) return undefined;
    const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
    const sector = ((hue % 360) + 360) % 360 / 60;
    const secondary = chroma * (1 - Math.abs(sector % 2 - 1));
    const primaries = sector < 1 ? [chroma, secondary, 0] : sector < 2 ? [secondary, chroma, 0]
      : sector < 3 ? [0, chroma, secondary] : sector < 4 ? [0, secondary, chroma]
        : sector < 5 ? [secondary, 0, chroma] : [chroma, 0, secondary];
    rgb = primaries.map(channel => (channel + lightness - chroma / 2) * 255);
  }
  const bytes = [...rgb, ...(alphaText === undefined ? [] : [alpha * 255])];
  return `#${bytes.map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
}

function paint(value: string, tokenPaint = false): PaintV1 {
  if (value === 'none') return { kind: 'none' };
  if (value === 'currentColor') return { kind: 'token', token: 'currentColor' };
  if (tokenPaint) {
    const token = /^var\(--if-([A-Za-z0-9_-]+)\)$/.exec(value);
    if (token) return { kind: 'token', token: token[1]! };
  }
  if (value.toLowerCase() === 'transparent') return { kind: 'color', value: '#00000000' };
  const key = value.toLowerCase();
  const named = Object.hasOwn(colorName, key) ? colorName[key as keyof typeof colorName] : undefined;
  if (named) return { kind: 'color', value: `#${named.map(channel => channel.toString(16).padStart(2, '0')).join('')}` };
  if (/^#[0-9a-fA-F]{3}$/.test(value)) {
    const digits = value.slice(1).toLowerCase();
    return { kind: 'color', value: `#${[...digits].map(digit => digit + digit).join('')}` };
  }
  if (/^#[0-9a-fA-F]{4}$/.test(value)) {
    return { kind: 'color', value: `#${[...value.slice(1).toLowerCase()].map(digit => digit + digit).join('')}` };
  }
  if (/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/.test(value)) {
    return { kind: 'color', value: value.toLowerCase() };
  }
  const functional = functionalPaint(value);
  if (functional) return { kind: 'color', value: functional };
  throw new TypeError('import.paint-unsupported');
}

function styled(parent: Style, attributes: Record<string, string>, diagonal: number, tokenPaint = false): Style {
  const fillOpacity = attributes['fill-opacity'] === undefined ? parent.fillOpacity : Number(attributes['fill-opacity']);
  const strokeOpacity = attributes['stroke-opacity'] === undefined ? parent.strokeOpacity : Number(attributes['stroke-opacity']);
  if (fillOpacity < 0 || fillOpacity > 1 || strokeOpacity < 0 || strokeOpacity > 1) {
    throw new TypeError('import.opacity-unsupported');
  }
  const cap = attributes['stroke-linecap'] ?? parent.cap;
  const join = attributes['stroke-linejoin'] ?? parent.join;
  const fillRule = attributes['fill-rule'] ?? parent.fillRule;
  if (cap !== 'butt' && cap !== 'round' && cap !== 'square') throw new TypeError('import.stroke-unsupported');
  if (join !== 'miter' && join !== 'round' && join !== 'bevel') throw new TypeError('import.stroke-unsupported');
  if (fillRule !== 'nonzero' && fillRule !== 'evenodd') throw new TypeError('import.fill-rule-unsupported');
  const strokeWidth = length(attributes['stroke-width'], diagonal, parent.strokeWidth);
  const miterLimit = num(attributes['stroke-miterlimit'], parent.miterLimit);
  if (strokeWidth < 0 || miterLimit < 1) throw new TypeError('import.stroke-unsupported');
  const dash = attributes['stroke-dasharray'] === undefined ? parent.dash
    : attributes['stroke-dasharray'].trim() === 'none' ? undefined : list(attributes['stroke-dasharray']);
  if (dash?.some(value => value < 0)) throw new TypeError('import.stroke-unsupported');
  return { fill: attributes.fill === undefined ? parent.fill : paint(attributes.fill, tokenPaint), fillOpacity, fillRule,
    stroke: attributes.stroke === undefined ? parent.stroke : paint(attributes.stroke, tokenPaint),
    strokeOpacity, strokeWidth, cap, join, miterLimit, ...(dash ? { dash } : {}) };
}

function transform(value: string | undefined): MatrixV1 | undefined {
  if (value === undefined) return undefined;
  let result: MatrixV1 = IDENTITY;
  const operation = /([A-Za-z]+)\s*\(([^()]*)\)/g;
  for (const match of value.matchAll(operation)) {
    const args = rawList(match[2]!);
    let next: MatrixV1;
    switch (match[1]) {
      case 'matrix': next = args as MatrixV1; break;
      case 'translate': next = [1, 0, 0, 1, args[0]!, args[1] ?? 0]; break;
      case 'scale': next = [args[0]!, 0, 0, args[1] ?? args[0]!, 0, 0]; break;
      case 'rotate': {
        const [sin, cos] = dSinCosDegrees(args[0]!);
        const rotation: MatrixV1 = [cos, sin, -sin, cos, 0, 0];
        const center: MatrixV1 = [1, 0, 0, 1, args[1] ?? 0, args[2] ?? 0];
        next = multiply(multiply(center, rotation), [1, 0, 0, 1, -center[4], -center[5]]);
        break;
      }
      case 'skewX': next = [1, 0, skew(args[0]!), 1, 0, 0]; break;
      case 'skewY': next = [1, skew(args[0]!), 0, 1, 0, 0]; break;
      default: throw new TypeError('import.transform-invalid');
    }
    result = multiply(result, next);
  }
  if (result.some(value => !Number.isFinite(value) || Math.abs(value) > 1e6)) {
    throw new TypeError('import.transform-invalid');
  }
  return quantizeMatrix(result);
}

function withOpacity(value: PaintV1, opacity: number): PaintV1 {
  if (opacity === 1 || value.kind === 'none') return value;
  if (value.kind !== 'color') throw new TypeError('import.opacity-unsupported');
  const originalAlpha = value.value.length === 9 ? Number.parseInt(value.value.slice(7), 16) : 255;
  const alpha = Math.round(originalAlpha * opacity).toString(16).padStart(2, '0');
  return { kind: 'color', value: `${value.value.slice(0, 7)}${alpha}` };
}

function stroke(style: Style): StrokeV1 {
  return { paint: withOpacity(style.stroke, style.strokeOpacity), width: style.strokeWidth, cap: style.cap, join: style.join,
    miterLimit: style.miterLimit, ...(style.dash ? { dash: style.dash } : {}) };
}

function skew(degrees: number): number {
  try { return dTanDegrees(degrees); } catch { throw new TypeError('import.transform-invalid'); }
}

/** Convert an already validated, expanded SVG AST without importing markup into the DOM. */
export function canonicalizeSvgAst(ast: SvgElement, options: CanonicalizeOptions): CanonicalSvgImport {
  if (ast.name !== 'svg') throw new TypeError('import.invalid-root');
  const rootWidth = ast.attributes.width === undefined ? undefined : Number(ast.attributes.width.replace(/px$/, ''));
  const rootHeight = ast.attributes.height === undefined ? undefined : Number(ast.attributes.height.replace(/px$/, ''));
  const viewBox = ast.attributes.viewBox === undefined
    ? rootWidth !== undefined && rootHeight !== undefined ? [0, 0, num(String(rootWidth)), num(String(rootHeight))] : []
    : list(ast.attributes.viewBox);
  if (viewBox.length !== 4 || viewBox[2]! <= 0 || viewBox[3]! <= 0) throw new TypeError('import.viewbox-invalid');
  const viewportWidth = viewBox[2]!;
  const viewportHeight = viewBox[3]!;
  const viewportDiagonal = dHypot(viewportWidth, viewportHeight) / Math.SQRT2;
  const initial: Style = { fill: { kind: 'color', value: '#000000' }, fillOpacity: 1,
    stroke: { kind: 'none' }, strokeOpacity: 1,
    fillRule: 'nonzero', strokeWidth: 1, cap: 'butt', join: 'miter', miterLimit: 4 };
  let arcConverted = false;
  const usedHints = new Set<UUID>();
  // Clip bookkeeping for the flattening pass: source element and referenced clip id per scene node.
  const sourceOf = new WeakMap<SceneNodeV1, SvgElement>();
  const clipOf = new Map<SceneNodeV1, string>();
  const clipElements = new Map<string, SvgElement>();
  const collect = (element: SvgElement): void => {
    if (element.name === 'clipPath' && element.attributes.id && !clipElements.has(element.attributes.id)) {
      clipElements.set(element.attributes.id, element);
    }
    element.children.forEach(collect);
  };
  collect(ast);
  const convert = (element: SvgElement, inherited: Style, viewport: Viewport,
    useSize?: { width?: string | undefined; height?: string | undefined }): SceneNodeV1 | null =>
    atElement(element, () => {
      const node = convertElement(element, inherited, viewport, useSize);
      const reference = element.attributes['clip-path']?.trim();
      if (node && reference !== undefined && reference !== 'none') {
        const id = /^url\(#([^\s#()'"]+)\)$/.exec(reference)?.[1];
        if (!id || !clipElements.has(id)) throw new TypeError('import.clip-reference-invalid');
        // Engines disagree on the coordinate space of a clip on a nested viewport (Firefox vs Chromium/WebKit).
        if (element.name === 'svg' || element.name === 'symbol') throw new TypeError('import.clip-unsupported');
        clipOf.set(node, id);
      }
      if (node) sourceOf.set(node, element);
      return node;
    });
  const convertElement = (element: SvgElement, inherited: Style, viewport: Viewport,
    useSize?: { width?: string | undefined; height?: string | undefined }): SceneNodeV1 | null => {
    if (element.name === 'defs' || element.name === 'clipPath') return null;
    // A symbol renders only through `use`; a nested `svg` establishes a new viewport.
    if (element.name === 'symbol' && !useSize) return null;
    const allowed = GEOMETRY[element.name];
    if (!allowed) throw namedError('import.element-unsupported', element.name);
    for (const attribute of Object.keys(element.attributes)) {
      if (!COMMON.includes(attribute) && !allowed.includes(attribute)) {
        throw namedError('import.attribute-unsupported', element.name, attribute);
      }
    }
    const style = styled(inherited, element.attributes, viewport.diagonal, options.tokenPaint);
    const matrix = transform(element.attributes.transform);
    const hint = element.attributes['data-if-id'];
    const hinted = hint !== undefined && options.hintIds?.has(hint) && !usedHints.has(hint) ? hint : undefined;
    if (hinted !== undefined) usedHints.add(hinted);
    const base = { id: hinted ?? options.nextNodeId(), visible: true, locked: false,
      ...(element.attributes.id ? { name: element.attributes.id } : {}),
      ...(element.attributes.opacity === undefined ? {} : { opacity: num(element.attributes.opacity) }),
      ...(matrix ? { transform: matrix } : {}) };
    if (base.opacity !== undefined && (base.opacity < 0 || base.opacity > 1)) throw new TypeError('import.opacity-unsupported');
    if (element.name === 'svg' || element.name === 'symbol') {
      const a = element.attributes;
      const svgLength = (value: string | undefined, scale: number): number => length(value?.replace(/px$/, ''), scale);
      const width = svgLength(useSize?.width ?? (element.name === 'svg' ? a.width : undefined) ?? '100%', viewport.width);
      const height = svgLength(useSize?.height ?? (element.name === 'svg' ? a.height : undefined) ?? '100%', viewport.height);
      if (width < 0 || height < 0) throw new TypeError('import.geometry-invalid');
      if (width === 0 || height === 0) return null;
      const x = element.name === 'svg' ? length(a.x, viewport.width) : 0;
      const y = element.name === 'svg' ? length(a.y, viewport.height) : 0;
      const box = a.viewBox === undefined ? [0, 0, width, height] : list(a.viewBox);
      if (box.length !== 4 || box[2]! <= 0 || box[3]! <= 0) throw new TypeError('import.viewbox-invalid');
      const mapping = a.viewBox === undefined ? [1, 0, 0, 1, x, y] as MatrixV1
        : viewBoxMatrix(box, x, y, width, height, a.preserveAspectRatio);
      const inner: Viewport = { width: box[2]!, height: box[3]!, diagonal: dHypot(box[2]!, box[3]!) / Math.SQRT2 };
      const children = element.children.map(child => convert(child, style, inner))
        .filter((node): node is SceneNodeV1 => node !== null);
      // Nested viewports clip to their viewport rectangle; content must not depend on that clip.
      const visible = { minX: (x - mapping[4]) / mapping[0], minY: (y - mapping[5]) / mapping[3],
        maxX: (x + width - mapping[4]) / mapping[0], maxY: (y + height - mapping[5]) / mapping[3] };
      for (const child of children) {
        const extent = paintedExtent(child);
        if (extent && (extent.minX < visible.minX - 1e-3 || extent.minY < visible.minY - 1e-3
          || extent.maxX > visible.maxX + 1e-3 || extent.maxY > visible.maxY + 1e-3)) {
          throw new TypeError('import.viewport-overflow');
        }
      }
      return { ...base, transform: quantizeMatrix(multiply(base.transform ?? IDENTITY, mapping)), type: 'group', children };
    }
    if (element.name === 'g' || element.name === 'use-instance') {
      if (element.name === 'use-instance') {
        const target = element.children[0]!;
        const sized = element.attributes.width !== undefined || element.attributes.height !== undefined;
        if (sized && target.name !== 'symbol' && target.name !== 'svg') {
          throw namedError('import.attribute-unsupported', 'use', element.attributes.width !== undefined ? 'width' : 'height');
        }
        const placement: MatrixV1 = [1, 0, 0, 1,
          length(element.attributes.x, viewport.width), length(element.attributes.y, viewport.height)];
        base.transform = quantizeMatrix(multiply(base.transform ?? IDENTITY, placement));
        const child = target.name === 'symbol' || target.name === 'svg'
          ? convert(target, style, viewport, { width: element.attributes.width, height: element.attributes.height })
          : convert(target, style, viewport);
        return { ...base, type: 'group', children: child ? [child] : [] };
      }
      const children = element.children.map(child => convert(child, style, viewport))
        .filter((node): node is SceneNodeV1 => node !== null);
      return { ...base, type: 'group', children };
    }
    if (element.children.length) throw new TypeError('import.element-children');
    const fills = { fill: withOpacity(style.fill, style.fillOpacity),
      ...(style.stroke.kind === 'none' ? {} : { stroke: stroke(style) }) };
    if (element.name === 'rect') {
      const a = element.attributes;
      const rx = length(a.rx, viewport.width, length(a.ry, viewport.height));
      const ry = length(a.ry, viewport.height, rx);
      const width = length(a.width, viewport.width);
      const height = length(a.height, viewport.height);
      if (width < 0 || height < 0 || rx < 0 || ry < 0) {
        throw new TypeError('import.geometry-invalid');
      }
      const clampedRx = rx > width / 2 ? Math.floor(width * 500) / 1000 : rx;
      const clampedRy = ry > height / 2 ? Math.floor(height * 500) / 1000 : ry;
      return { ...base, type: 'rect', x: length(a.x, viewport.width), y: length(a.y, viewport.height), width, height,
        rx: clampedRx, ry: clampedRy, ...fills };
    }
    if (element.name === 'circle' || element.name === 'ellipse') {
      const a = element.attributes;
      const rx = element.name === 'circle' ? length(a.r, viewport.diagonal) : length(a.rx, viewport.width);
      const ry = element.name === 'circle' ? rx : length(a.ry, viewport.height);
      if (rx < 0 || ry < 0) throw new TypeError('import.geometry-invalid');
      return { ...base, type: 'ellipse', cx: length(a.cx, viewport.width), cy: length(a.cy, viewport.height),
        rx, ry, ...fills };
    }
    if (element.name === 'line') {
      const a = element.attributes;
      return { ...base, type: 'line', x1: length(a.x1, viewport.width), y1: length(a.y1, viewport.height),
        x2: length(a.x2, viewport.width), y2: length(a.y2, viewport.height), stroke: stroke(style) };
    }
    if (element.name === 'polyline' || element.name === 'polygon') {
      const points = list(element.attributes.points ?? '');
      if (points.length < 4 || points.length % 2) throw new TypeError('import.geometry-invalid');
      if (style.fillRule === 'evenodd') {
        const start: [number, number] = [points[0]!, points[1]!];
        const segments = [];
        for (let index = 2; index < points.length; index += 2) {
          segments.push({ k: 'L' as const, to: [points[index]!, points[index + 1]!] as [number, number] });
        }
        return { ...base, type: 'path', path: [{ start, segments, closed: element.name === 'polygon' }],
          fillRule: 'evenodd', ...fills };
      }
      return { ...base, type: 'polyline', points,
        closed: element.name === 'polygon', ...fills };
    }
    const converted = canonicalizePathData(element.attributes.d ?? '');
    arcConverted ||= converted.arcConverted;
    return { ...base, type: 'path', path: converted.path, fillRule: style.fillRule, ...fills };
  };
  atElement(ast, () => {
    for (const attribute of Object.keys(ast.attributes)) {
      if (!COMMON.includes(attribute) && !ROOT.includes(attribute)) throw namedError('import.attribute-unsupported', 'svg', attribute);
    }
    if (ast.attributes.transform !== undefined || ast.attributes.opacity !== undefined) {
      throw new TypeError('import.root-transform-unsupported');
    }
    if ((ast.attributes['clip-path'] ?? 'none').trim() !== 'none') throw new TypeError('import.clip-unsupported');
  });
  if ((rootWidth === undefined) !== (rootHeight === undefined)
    || rootWidth !== undefined && rootHeight !== undefined
      && (rootWidth <= 0 || rootHeight <= 0
        || Math.abs(rootWidth * viewBox[3]! - rootHeight * viewBox[2]!) > 1e-6)) {
    throw new TypeError('import.viewport-aspect-unsupported');
  }
  const rootStyle = styled(initial, ast.attributes, viewportDiagonal, options.tokenPaint);
  const rootViewport: Viewport = { width: viewportWidth, height: viewportHeight, diagonal: viewportDiagonal };
  const converted = ast.children.map(child => convert(child, rootStyle, rootViewport)).filter((node): node is SceneNodeV1 => node !== null);

  // Simple clipPath flattening (SECURITY_AND_LICENSING; ADR-011 explicit lossy conversion): each clipped
  // filled primitive is replaced by its Boolean intersection with the clip region. Anything else rejects the
  // whole import, so no partially clipped icon is ever produced.
  const regions = new Map<string, ClipRegion>();
  const region = (id: string): ClipRegion => {
    const cached = regions.get(id);
    if (cached) return cached;
    const element = clipElements.get(id)!;
    const built = atElement(element, () => {
      const a = element.attributes;
      if ((a.clipPathUnits ?? 'userSpaceOnUse') !== 'userSpaceOnUse' || a['clip-path'] !== undefined) {
        throw new TypeError('import.clip-unsupported');
      }
      const clipRule = (value: string | undefined, fallback: 'nonzero' | 'evenodd'): 'nonzero' | 'evenodd' => {
        if (value === undefined) return fallback;
        if (value !== 'nonzero' && value !== 'evenodd') throw new TypeError('import.clip-unsupported');
        return value;
      };
      const ruleOfClip = clipRule(a['clip-rule'], 'nonzero');
      const outer = transform(a.transform) ?? IDENTITY;
      const shapes = element.children.map(child => atElement(child, () => {
        if (!CLIP_SHAPES.has(child.name) || child.attributes['clip-path'] !== undefined) throw new TypeError('import.clip-unsupported');
        const { 'clip-rule': rule, ...attributes } = child.attributes;
        const node = convert({ ...child, attributes: { ...attributes, fill: '#000', stroke: 'none',
          'fill-rule': clipRule(rule, ruleOfClip) } }, initial, rootViewport)!;
        const shape = fillPath(node);
        return { path: transformPath(shape.path, multiply(outer, node.transform ?? IDENTITY)), fillRule: shape.fillRule };
      }));
      return unionAll(engine(), shapes);
    });
    regions.set(id, built);
    return built;
  };
  const engine = (): IGeometryEngine => {
    if (!options.geometry) throw new TypeError('import.clip-unsupported');
    return options.geometry;
  };
  const flatten = (node: SceneNodeV1, inherited: readonly ClipRegion[]): SceneNodeV1 | null => {
    const source = sourceOf.get(node);
    const run = (): SceneNodeV1 | null => {
      const own = clipOf.get(node);
      if (!own && !inherited.length) return node;
      const toContent = node.transform ? invert(node.transform) : IDENTITY;
      const clips = inherited.map(clip => ({ path: transformPath(clip.path, toContent), fillRule: clip.fillRule }));
      // An element's own clip is in its user space after its transform, i.e. its content space; `use` x/y
      // belong to the generated group's transform, so a clip on `use` sees them too (SVG 2 §5.6.3).
      if (own) clips.push(region(own));
      if (node.type === 'group') {
        const children = node.children.map(child => flatten(child, clips)).filter((child): child is SceneNodeV1 => child !== null);
        // A group whose content is clipped away entirely renders nothing.
        return children.length || !node.children.length ? { ...node, children } : null;
      }
      const stroked = 'stroke' in node && node.stroke !== undefined && node.stroke.paint.kind !== 'none';
      if (stroked) throw new TypeError('import.clip-unsupported');
      const fill = 'fill' in node ? node.fill : undefined;
      if (node.type === 'line' || !fill || fill.kind === 'none') return null;
      const path = intersectAll(engine(), fillPath(node), clips);
      if (!path.length) return null;
      return { id: node.id, visible: node.visible, locked: node.locked, ...(node.name ? { name: node.name } : {}),
        ...(node.opacity === undefined ? {} : { opacity: node.opacity }), ...(node.transform ? { transform: node.transform } : {}),
        type: 'path', path, fillRule: 'nonzero', fill };
    };
    return source ? atElement(source, run) : run();
  };
  const nodes = clipOf.size ? converted.map(node => flatten(node, [])).filter((node): node is SceneNodeV1 => node !== null) : converted;
  const diagnostics: CanonicalSvgImport['diagnostics'] = [];
  if (arcConverted) diagnostics.push({ code: 'import.arc-converted', severity: 'info', message: 'SVG arcs were converted to cubic segments' });
  if (clipOf.size) {
    diagnostics.push({ code: 'import.clip-flattened', severity: 'warning',
      message: 'Clip paths were flattened into the clipped shapes by Boolean intersection' });
  }
  let finalViewBox = viewBox as IconV1['viewBox'];
  let finalNodes = nodes;
  const fitted = options.fit ? fitToCanvas(finalViewBox, nodes, options.fit) : null;
  if (fitted) {
    const [width, height] = fitted.from;
    const factor = Number(fitted.scale.toPrecision(3));
    finalViewBox = fitted.viewBox;
    finalNodes = fitted.nodes;
    diagnostics.push({ code: 'import.canvas-fitted', severity: fitted.insideSafeArea ? 'warning' : 'info',
      message: `Scaled from ${width} \u00d7 ${height} to the ${options.fit!.width} \u00d7 ${options.fit!.height} canvas (\u00d7${factor})`
        + `${fitted.insideSafeArea ? ', reduced to stay inside the safe area' : ''} and centred; stroke widths scaled with it` });
  }
  return { icon: { id: options.iconId, name: options.name, aliases: [], tags: [],
    viewBox: finalViewBox, nodes: finalNodes, variants: [],
    accessibility: { kind: 'decorative' }, provenanceIds: [options.provenanceId] },
  diagnostics };
}
