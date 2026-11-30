import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { dSinCosDegrees, dTanDegrees, quantize, quantizeMatrix, type MatrixV1, type PaintV1, type ParamValueV1, type PathDataV1,
  type SceneNodeV1, type SegmentV1, type StrokeV1 } from '@iconforge/project-model';
import validate from './recipe.validator.mjs';
import type { IconRecipeV1, RecipeBoolean, RecipeNodeV1, RecipeNumber, RecipePaintV1 } from './types.js';

/**
 * Quantized recipe evaluator (ICON_RECIPE "Requirements", ADR-007, ADR-018). A pure function of (recipe, arguments,
 * id namespace): no clock, randomness, I/O or engine-dependent maths. Intermediate values use only IEEE-754 + - * /;
 * angles go through the project model's deterministic trigonometry; every emitted coordinate is quantized to 0.001
 * (matrices: 6 places for the linear part). The result is canonical scene nodes plus a source map back to recipe
 * nodes, including the parameters each node depends on, so a parameter edit is known to touch only those nodes.
 */
export interface RecipeSourceMapEntry { nodeId: string; recipeNodeId: string; parameters: string[] }
export interface RecipeEvaluation {
  viewBox: [number, number, number, number];
  parameters: Record<string, number | boolean>;
  nodes: SceneNodeV1[];
  sourceMap: RecipeSourceMapEntry[];
}
export interface EvaluateRecipeOptions {
  /** Parameter values overriding the declared defaults (type and range checked). */
  arguments?: Record<string, number | boolean>;
  /** Namespace for derived scene node ids, normally the icon id, so two icons from one recipe never share node ids. */
  idNamespace?: string;
}

export class RecipeError extends TypeError {
  constructor(readonly code: string, detail: string) { super(`${code}: ${detail}`); }
}

const MAX_DEPTH = 8;
const LIMIT = 4096;
const KAPPA = 0.5522847498307936; // 4/3·(√2−1): quarter-circle cubic handle, a constant (no trig)
const PARAM_REF = /^\$[a-z][a-zA-Z0-9]{0,31}$/;

/** Schema validation only (structure, patterns, ranges); `evaluateRecipe` adds the semantic checks. */
export function assertRecipe(input: unknown): IconRecipeV1 {
  if (!validate(input)) {
    throw new RecipeError('recipe.schema', (validate.errors ?? []).slice(0, 5).map(error => `${error.instancePath || '/'} ${error.message ?? 'invalid'}`).join('; '));
  }
  return input as IconRecipeV1;
}

/**
 * Deterministic node id from the namespace and recipe node id, in the model's UUIDv7 shape (version and variant bits set);
 * the 48-bit time field carries hash bits, not a timestamp, so re-evaluation always yields the same ids.
 */
export function recipeNodeUuid(namespace: string, recipeNodeId: string): string {
  const hex = bytesToHex(sha256(new TextEncoder().encode(`iconforge-recipe\u0000${namespace}\u0000${recipeNodeId}`))).slice(0, 32).split('');
  hex[12] = '7';
  hex[16] = '89ab'[parseInt(hex[16]!, 16) & 3]!;
  const s = hex.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

interface Bounds { left: number; top: number; right: number; bottom: number }
type Param = { type: 'number'; value: number; min?: number; max?: number } | { type: 'boolean'; value: boolean };

const q = (value: number): number => quantize(value);
const pt = (x: number, y: number): [number, number] => [q(x), q(y)];

function multiply(a: MatrixV1, b: MatrixV1): MatrixV1 {
  return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
}

function paintOf(name: string): PaintV1 {
  if (name === 'none') return { kind: 'none' };
  if (name.startsWith('#')) return { kind: 'color', value: name.toLowerCase() };
  return { kind: 'token', token: name };
}

class Evaluator {
  private readonly params = new Map<string, Param>();
  private readonly bounds = new Map<string, Bounds | null>();
  private readonly nodeDeps = new Map<string, Set<string>>();
  private deps = new Set<string>();
  private nodeId = '';

  constructor(private readonly recipe: IconRecipeV1, args: Record<string, number | boolean>) {
    for (const [name, declared] of Object.entries(recipe.parameters ?? {})) {
      const param: Param = typeof declared === 'number' ? { type: 'number', value: declared }
        : typeof declared === 'boolean' ? { type: 'boolean', value: declared }
          : declared.type === 'number' ? { type: 'number', value: declared.default,
            ...(declared.min === undefined ? {} : { min: declared.min }), ...(declared.max === undefined ? {} : { max: declared.max }) }
            : { type: 'boolean', value: declared.default };
      this.params.set(name, param);
      this.checkRange(name, param);
    }
    for (const [name, value] of Object.entries(args)) {
      const param = this.params.get(name);
      if (!param) throw new RecipeError('recipe.argument-unknown', `"${name.slice(0, 32)}" is not a declared parameter`);
      if (typeof value !== param.type || (typeof value === 'number' && !Number.isFinite(value))) {
        throw new RecipeError('recipe.argument-type', `"${name}" must be a ${param.type}`);
      }
      param.value = value;
      this.checkRange(name, param);
    }
  }

  private checkRange(name: string, param: Param): void {
    if (param.type !== 'number') return;
    if ((param.min !== undefined && param.value < param.min) || (param.max !== undefined && param.value > param.max)
      || (param.min !== undefined && param.max !== undefined && param.min > param.max)) {
      throw new RecipeError('recipe.argument-range', `"${name}" is outside its declared range`);
    }
  }

  get resolved(): Record<string, number | boolean> {
    return Object.fromEntries([...this.params].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, param]) => [name, param.value]));
  }

  private ref(value: string, type: 'number' | 'boolean'): number | boolean {
    if (!PARAM_REF.test(value)) throw new RecipeError('recipe.value-invalid', `"${value.slice(0, 40)}" in node "${this.nodeId}" is not a parameter reference`);
    const name = value.slice(1);
    const param = this.params.get(name);
    if (!param) throw new RecipeError('recipe.parameter-unknown', `$${name} in node "${this.nodeId}" is not declared`);
    if (param.type !== type) throw new RecipeError('recipe.parameter-type', `$${name} is a ${param.type}, node "${this.nodeId}" needs a ${type}`);
    this.deps.add(name);
    return param.value;
  }

  num(value: RecipeNumber, depth = 0): number {
    if (depth > MAX_DEPTH) throw new RecipeError('recipe.expression-depth', `node "${this.nodeId}" nests expressions deeper than ${MAX_DEPTH}`);
    let result: number;
    if (typeof value === 'number') result = value;
    else if (typeof value === 'string') result = this.ref(value, 'number') as number;
    else if ('op' in value) {
      const a = this.num(value.args[0], depth + 1);
      const b = this.num(value.args[1], depth + 1);
      if (value.op === 'div' && b === 0) throw new RecipeError('recipe.division-by-zero', `node "${this.nodeId}"`);
      result = value.op === 'add' ? a + b : value.op === 'sub' ? a - b : value.op === 'mul' ? a * b : value.op === 'div' ? a / b
        : value.op === 'min' ? Math.min(a, b) : Math.max(a, b);
    } else {
      const bounds = this.bounds.get(value.anchor);
      if (bounds === undefined) throw new RecipeError('recipe.anchor-unknown', `node "${this.nodeId}" anchors to "${value.anchor}", which is not an earlier node`);
      if (bounds === null) throw new RecipeError('recipe.anchor-unbounded', `node "${value.anchor}" has no evaluated bounds`);
      for (const name of this.nodeDeps.get(value.anchor)!) this.deps.add(name);
      const measured = { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom,
        centerX: (bounds.left + bounds.right) / 2, centerY: (bounds.top + bounds.bottom) / 2,
        width: bounds.right - bounds.left, height: bounds.bottom - bounds.top }[value.at];
      result = measured + (value.offset === undefined ? 0 : this.num(value.offset, depth + 1));
    }
    if (!Number.isFinite(result) || Math.abs(result) > LIMIT * 4) throw new RecipeError('recipe.out-of-range', `node "${this.nodeId}" evaluates outside ±${LIMIT * 4}`);
    return result;
  }

  private coord(value: RecipeNumber): number {
    const result = this.num(value);
    if (Math.abs(result) > LIMIT) throw new RecipeError('recipe.out-of-range', `node "${this.nodeId}" places geometry outside ±${LIMIT}`);
    return result;
  }

  private size(value: RecipeNumber, name: string): number {
    const result = this.coord(value);
    if (result < 0) throw new RecipeError('recipe.negative-size', `${name} of node "${this.nodeId}" is negative`);
    return result;
  }

  bool(value: RecipeBoolean): boolean {
    return typeof value === 'boolean' ? value : this.ref(value, 'boolean') as boolean;
  }

  private paint(node: RecipeNodeV1): { closed: { fill: PaintV1; stroke?: StrokeV1 }; open: StrokeV1 } {
    const merged: Required<Omit<RecipePaintV1, 'strokeWidth' | 'miterLimit'>> & { strokeWidth: RecipeNumber; miterLimit: RecipeNumber } = {
      stroke: 'currentColor', fill: 'currentColor', strokeWidth: 2, lineCap: 'round', lineJoin: 'round', miterLimit: 4,
      ...this.recipe.paint, ...node.paint };
    const width = this.size(merged.strokeWidth, 'stroke width');
    const miterLimit = this.num(merged.miterLimit);
    if (width > 256 || miterLimit < 1 || miterLimit > 100) throw new RecipeError('recipe.paint-range', `node "${this.nodeId}" stroke is out of range`);
    const stroke = (name: string): StrokeV1 => ({ paint: paintOf(name), width: q(width), cap: merged.lineCap, join: merged.lineJoin,
      miterLimit: q(miterLimit) });
    const { style } = this.recipe;
    const fillName = node.paint?.fill ?? (style === 'filled' || (style === 'duotone' && node.role === 'secondary') ? merged.fill : 'none');
    const strokeName = node.paint?.stroke ?? (style === 'filled' ? 'none' : merged.stroke);
    return { closed: { fill: paintOf(fillName), ...(strokeName === 'none' ? {} : { stroke: stroke(strokeName) }) }, open: stroke(strokeName) };
  }

  node(node: RecipeNodeV1, namespace: string): { scene: SceneNodeV1; entry: RecipeSourceMapEntry } {
    this.nodeId = node.id;
    this.deps = new Set();
    if (this.bounds.has(node.id)) throw new RecipeError('recipe.node-duplicate', `node id "${node.id}" is used twice`);
    const id = recipeNodeUuid(namespace, node.id);
    const visible = node.visible === undefined ? true : this.bool(node.visible);
    const base = { id, name: node.id, visible, locked: false, ...(node.role ? { role: node.role } : {}) };
    const paint = this.paint(node);
    let scene: SceneNodeV1;
    let bounds: Bounds | null;
    let pivot: [number, number] | null = null;
    switch (node.type) {
      case 'rect': case 'document': {
        const x = this.coord(node.x); const y = this.coord(node.y);
        const width = this.size(node.width, 'width'); const height = this.size(node.height, 'height');
        const radius = Math.min(node.radius === undefined ? 0 : this.size(node.radius, 'radius'), width / 2, height / 2);
        bounds = { left: x, top: y, right: x + width, bottom: y + height };
        if (node.type === 'rect') {
          scene = { ...base, type: 'rect', x: q(x), y: q(y), width: q(width), height: q(height), rx: q(radius), ry: q(radius), ...paint.closed };
        } else {
          const fold = Math.min(node.fold === undefined ? 0 : this.size(node.fold, 'fold'), width - radius, height - radius);
          scene = { ...base, type: 'path', path: documentPath(x, y, width, height, radius, fold), fillRule: 'nonzero', ...paint.closed };
        }
        break;
      }
      case 'circle': case 'ellipse': {
        const cx = this.coord(node.cx); const cy = this.coord(node.cy);
        const rx = node.type === 'circle' ? this.size(node.r, 'r') : this.size(node.rx, 'rx');
        const ry = node.type === 'circle' ? rx : this.size(node.ry, 'ry');
        bounds = { left: cx - rx, top: cy - ry, right: cx + rx, bottom: cy + ry };
        scene = { ...base, type: 'ellipse', cx: q(cx), cy: q(cy), rx: q(rx), ry: q(ry), ...paint.closed };
        break;
      }
      case 'line': {
        const x1 = this.coord(node.x1); const y1 = this.coord(node.y1); const x2 = this.coord(node.x2); const y2 = this.coord(node.y2);
        bounds = { left: Math.min(x1, x2), top: Math.min(y1, y2), right: Math.max(x1, x2), bottom: Math.max(y1, y2) };
        scene = { ...base, type: 'line', x1: q(x1), y1: q(y1), x2: q(x2), y2: q(y2), stroke: paint.open };
        break;
      }
      case 'polyline': case 'regularPolygon': case 'medicalCross': {
        let points: number[];
        let closed = true;
        if (node.type === 'polyline') {
          if (node.points.length % 2 !== 0) throw new RecipeError('recipe.points-odd', `node "${node.id}" needs x,y pairs`);
          points = node.points.map(value => this.coord(value));
          closed = node.closed;
        } else if (node.type === 'regularPolygon') {
          const cx = this.coord(node.cx); const cy = this.coord(node.cy); const r = this.size(node.r, 'r');
          const sides = this.num(node.sides);
          if (!Number.isInteger(sides) || sides < 3 || sides > 64) throw new RecipeError('recipe.sides-invalid', `node "${node.id}" needs 3 to 64 whole sides`);
          const rotation = node.rotation === undefined ? 0 : this.num(node.rotation);
          points = [];
          for (let index = 0; index < sides; index++) {
            const [sin, cos] = dSinCosDegrees(rotation - 90 + (360 * index) / sides);
            points.push(cx + r * cos, cy + r * sin);
          }
        } else {
          const cx = this.coord(node.cx); const cy = this.coord(node.cy); const size = this.size(node.size, 'size');
          const thickness = node.thickness === undefined ? size / 3 : this.size(node.thickness, 'thickness');
          if (thickness <= 0 || thickness >= size) throw new RecipeError('recipe.cross-thickness', `node "${node.id}" thickness must be between 0 and size`);
          const h = size / 2; const t = thickness / 2;
          points = [cx - t, cy - h, cx + t, cy - h, cx + t, cy - t, cx + h, cy - t, cx + h, cy + t, cx + t, cy + t,
            cx + t, cy + h, cx - t, cy + h, cx - t, cy + t, cx - h, cy + t, cx - h, cy - t, cx - t, cy - t];
        }
        const xs = points.filter((_, index) => index % 2 === 0); const ys = points.filter((_, index) => index % 2 === 1);
        bounds = { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
        scene = { ...base, type: 'polyline', points: points.map(q), closed,
          ...(closed ? paint.closed : { fill: { kind: 'none' as const }, stroke: paint.open }) };
        break;
      }
      case 'arc': {
        const cx = this.coord(node.cx); const cy = this.coord(node.cy); const r = this.size(node.r, 'r');
        const start = this.num(node.start); const end = this.num(node.end);
        if (!(end > start) || end - start > 360) throw new RecipeError('recipe.arc-sweep', `node "${node.id}" needs 0 < end - start <= 360`);
        const path = arcPath(cx, cy, r, start, end);
        bounds = { left: cx - r, top: cy - r, right: cx + r, bottom: cy + r };
        scene = { ...base, type: 'path', path, fillRule: 'nonzero', fill: { kind: 'none' }, stroke: paint.open };
        break;
      }
      case 'component': {
        const x = node.x === undefined ? 0 : this.coord(node.x); const y = node.y === undefined ? 0 : this.coord(node.y);
        const args: Record<string, ParamValueV1> = {};
        for (const name of Object.keys(node.arguments ?? {}).sort()) {
          const value = node.arguments![name]!;
          args[name] = typeof value === 'string' && value.startsWith('$') ? this.ref(value, typeof this.params.get(value.slice(1))?.value === 'boolean' ? 'boolean' : 'number') : value;
        }
        bounds = null;
        pivot = [x, y];
        scene = { ...base, type: 'instance', componentId: node.componentId, arguments: args,
          ...(x !== 0 || y !== 0 ? { transform: quantizeMatrix([1, 0, 0, 1, x, y]) } : {}) };
        break;
      }
    }
    if (node.rotate !== undefined) {
      const angle = this.num(node.rotate);
      const [cx, cy] = pivot ?? [(bounds!.left + bounds!.right) / 2, (bounds!.top + bounds!.bottom) / 2];
      if (angle % 360 !== 0) {
        const [sin, cos] = dSinCosDegrees(angle);
        const rotation: MatrixV1 = [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy];
        const translate: MatrixV1 = node.type === 'component' ? [1, 0, 0, 1, cx, cy] : [1, 0, 0, 1, 0, 0];
        scene = { ...scene, transform: quantizeMatrix(multiply(rotation, translate)) };
      }
    }
    this.bounds.set(node.id, bounds);
    this.nodeDeps.set(node.id, this.deps);
    return { scene, entry: { nodeId: id, recipeNodeId: node.id, parameters: [...this.deps].sort() } };
  }
}

/** Rounded rectangle with an optional folded top-right corner (second, open subpath draws the flap). */
function documentPath(x: number, y: number, w: number, h: number, r: number, fold: number): PathDataV1 {
  const k = r * KAPPA;
  const start = pt(x + r, y);
  let last = start;
  const segments: SegmentV1[] = [];
  const line = (px: number, py: number): void => {
    const to = pt(px, py);
    if (to[0] !== last[0] || to[1] !== last[1]) segments.push({ k: 'L', to });
    last = to;
  };
  const corner = (c1x: number, c1y: number, c2x: number, c2y: number, px: number, py: number): void => {
    if (r <= 0) return;
    last = pt(px, py);
    segments.push({ k: 'C', c1: pt(c1x, c1y), c2: pt(c2x, c2y), to: last });
  };
  if (fold > 0) { line(x + w - fold, y); line(x + w, y + fold); }
  else { line(x + w - r, y); corner(x + w - r + k, y, x + w, y + r - k, x + w, y + r); }
  line(x + w, y + h - r);
  corner(x + w, y + h - r + k, x + w - r + k, y + h, x + w - r, y + h);
  line(x + r, y + h);
  corner(x + r - k, y + h, x, y + h - r + k, x, y + h - r);
  line(x, y + r);
  corner(x, y + r - k, x + r - k, y, x + r, y);
  const outline = { start, segments, closed: true };
  if (fold <= 0) return [outline];
  return [outline, { start: pt(x + w - fold, y), segments: [{ k: 'L', to: pt(x + w - fold, y + fold) }, { k: 'L', to: pt(x + w, y + fold) }], closed: false }];
}

/** Circular arc as cubic segments of at most 90° each (handle 4/3·tan(θ/4), deterministic trig). */
function arcPath(cx: number, cy: number, r: number, start: number, end: number): PathDataV1 {
  const count = Math.ceil((end - start) / 90);
  const step = (end - start) / count;
  const handle = (4 / 3) * dTanDegrees(step / 4) * r;
  const at = (degrees: number): [number, number, number, number] => {
    const [sin, cos] = dSinCosDegrees(degrees);
    return [cx + r * cos, cy + r * sin, -sin, cos];
  };
  const [sx, sy] = at(start);
  const segments: SegmentV1[] = [];
  for (let index = 0; index < count; index++) {
    const [x0, y0, tx0, ty0] = at(start + step * index);
    const [x1, y1, tx1, ty1] = at(start + step * (index + 1));
    segments.push({ k: 'C', c1: pt(x0 + handle * tx0, y0 + handle * ty0), c2: pt(x1 - handle * tx1, y1 - handle * ty1), to: pt(x1, y1) });
  }
  return [{ start: pt(sx, sy), segments, closed: end - start === 360 }];
}

/** Validate and evaluate a recipe to canonical, quantized scene nodes. Throws `RecipeError` with a stable code. */
export function evaluateRecipe(input: unknown, options: EvaluateRecipeOptions = {}): RecipeEvaluation {
  const recipe = assertRecipe(input);
  const evaluator = new Evaluator(recipe, options.arguments ?? {});
  const nodes: SceneNodeV1[] = [];
  const sourceMap: RecipeSourceMapEntry[] = [];
  for (const node of recipe.nodes) {
    const { scene, entry } = evaluator.node(node, options.idNamespace ?? '');
    nodes.push(scene);
    sourceMap.push(entry);
  }
  return { viewBox: [0, 0, recipe.canvas.width, recipe.canvas.height], parameters: evaluator.resolved, nodes, sourceMap };
}
