import type { NodeUpdateOp } from '@iconforge/commands';
import { quantize, quantizeMatrix, type MatrixV1, type SceneNodeV1 } from '@iconforge/project-model';

/**
 * Expert numeric inspector (UX "Contextual inspector", WF "Expert mode"). Pure: maps a node to exact fields and a field
 * edit to typed `node.update` operations. Beginner capability decisions stay in `capabilities.ts`.
 */
export type FieldKey = 'tx' | 'ty' | 'rotation' | 'scaleX' | 'scaleY' | 'x' | 'y' | 'width' | 'height' | 'radius'
  | 'cx' | 'cy' | 'rx' | 'ry' | 'x1' | 'y1' | 'x2' | 'y2' | 'opacity' | 'strokeWidth' | 'miterLimit';
export interface NumericField { key: FieldKey; label: string; value: number; step: number; disabled: boolean }
export interface FieldGroup { title: string; fields: NumericField[]; reason: string }

const IDENTITY: MatrixV1 = [1, 0, 0, 1, 0, 0];
const SKEW_REASON = 'This layer is skewed; rotation and scale are read-only here. Edit position only, or reset the transform.';

/** Safe arithmetic (numbers, + - * /, parentheses); no eval, so it is CSP-clean. Returns null on anything else. */
export function evaluateNumber(text: string): number | null {
  const tokens = text.replace(/\s+/g, '').match(/\d*\.?\d+(?:e[+-]?\d+)?|[-+*/()]/gi);
  if (!tokens || tokens.join('') !== text.replace(/\s+/g, '') || tokens.length > 64) return null;
  let position = 0;
  const expression = (): number => {
    let value = term();
    while (tokens[position] === '+' || tokens[position] === '-') value = tokens[position++] === '+' ? value + term() : value - term();
    return value;
  };
  const term = (): number => {
    let value = factor();
    while (tokens[position] === '*' || tokens[position] === '/') value = tokens[position++] === '*' ? value * factor() : value / factor();
    return value;
  };
  const factor = (): number => {
    const token = tokens[position++];
    if (token === '-') return -factor();
    if (token === '+') return factor();
    if (token === '(') {
      const value = expression();
      if (tokens[position++] !== ')') throw new SyntaxError('paren');
      return value;
    }
    if (token === undefined || !/^[\d.]/.test(token)) throw new SyntaxError('token');
    return Number(token);
  };
  try {
    const value = expression();
    return position === tokens.length && Number.isFinite(value) ? value : null;
  } catch { return null; }
}

export interface Decomposed { tx: number; ty: number; rotation: number; scaleX: number; scaleY: number; skewed: boolean }

export function decomposeTransform(matrix: MatrixV1 = IDENTITY): Decomposed {
  const [a, b, c, d, e, f] = matrix;
  const scaleX = Math.hypot(a, b);
  const scaleY = scaleX === 0 ? 0 : (a * d - b * c) / scaleX;
  const skewed = scaleX === 0 || Math.abs(a * c + b * d) > 1e-6;
  return { tx: e, ty: f, rotation: quantize(Math.atan2(b, a) * 180 / Math.PI), scaleX: quantize(scaleX),
    scaleY: quantize(scaleY), skewed };
}

export function composeTransform(parts: Omit<Decomposed, 'skewed'>): MatrixV1 {
  const radians = parts.rotation * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return quantizeMatrix([parts.scaleX * cos, parts.scaleX * sin, -parts.scaleY * sin, parts.scaleY * cos,
    quantize(parts.tx), quantize(parts.ty)]);
}

const field = (key: FieldKey, label: string, value: number, step = 0.5, disabled = false): NumericField =>
  ({ key, label, value, step, disabled });

export function inspectorGroups(node: SceneNodeV1): FieldGroup[] {
  const t = decomposeTransform(node.transform);
  const groups: FieldGroup[] = [{ title: 'Transform', reason: t.skewed ? SKEW_REASON : '', fields: [
    field('tx', 'Translate X', t.tx), field('ty', 'Translate Y', t.ty),
    field('rotation', 'Rotation (degrees)', t.rotation, 1, t.skewed),
    field('scaleX', 'Scale X', t.scaleX, 0.1, t.skewed), field('scaleY', 'Scale Y', t.scaleY, 0.1, t.skewed)] }];
  if (node.type === 'rect') {
    groups.push({ title: 'Geometry', reason: '', fields: [field('x', 'X', node.x), field('y', 'Y', node.y),
      field('width', 'Width', node.width), field('height', 'Height', node.height), field('radius', 'Corner radius', node.rx)] });
  } else if (node.type === 'ellipse') {
    groups.push({ title: 'Geometry', reason: '', fields: [field('cx', 'Center X', node.cx), field('cy', 'Center Y', node.cy),
      field('rx', 'Radius X', node.rx), field('ry', 'Radius Y', node.ry)] });
  } else if (node.type === 'line') {
    groups.push({ title: 'Geometry', reason: '', fields: [field('x1', 'Start X', node.x1), field('y1', 'Start Y', node.y1),
      field('x2', 'End X', node.x2), field('y2', 'End Y', node.y2)] });
  } else if (node.type === 'path') {
    groups.push({ title: 'Geometry', reason: 'Edit path geometry with the node tools in the Paths dock.', fields: [] });
  } else if (node.type !== 'group' && node.type !== 'instance') {
    groups.push({ title: 'Geometry', reason: 'Polyline points are edited on the canvas.', fields: [] });
  }
  const paint = [field('opacity', 'Opacity', node.opacity ?? 1, 0.05)];
  if ('stroke' in node && node.stroke) {
    paint.push(field('strokeWidth', 'Stroke width', node.stroke.width, 0.25),
      field('miterLimit', 'Miter limit', node.stroke.miterLimit, 1));
  }
  groups.push({ title: 'Paint and stroke', reason: '', fields: paint });
  return groups;
}

/** Typed ops for one field edit; throws a user-facing message when the value cannot apply exactly. */
export function fieldOps(node: SceneNodeV1, key: FieldKey, raw: number): NodeUpdateOp[] {
  if (!Number.isFinite(raw)) throw new TypeError('Enter a number');
  const value = quantize(raw);
  if (key === 'tx' || key === 'ty' || key === 'rotation' || key === 'scaleX' || key === 'scaleY') {
    const parts = decomposeTransform(node.transform);
    if (parts.skewed && key !== 'tx' && key !== 'ty') throw new TypeError(SKEW_REASON);
    if ((key === 'scaleX' || key === 'scaleY') && value === 0) throw new TypeError('Scale cannot be zero');
    const current = node.transform ?? IDENTITY;
    const matrix: MatrixV1 = key === 'tx' ? [current[0], current[1], current[2], current[3], value, current[5]]
      : key === 'ty' ? [current[0], current[1], current[2], current[3], current[4], value]
        : composeTransform({ ...parts, [key]: value });
    return [{ op: 'setTransform', transform: matrix.every((part, index) => part === IDENTITY[index]) ? null : matrix }];
  }
  if (key === 'opacity') {
    if (value < 0 || value > 1) throw new TypeError('Opacity must be between 0 and 1');
    return [{ op: 'setOpacity', opacity: value === 1 ? null : value }];
  }
  if (key === 'strokeWidth' || key === 'miterLimit') {
    if (!('stroke' in node) || !node.stroke) throw new TypeError('This layer has no stroke');
    if (value <= 0 || (key === 'miterLimit' && value < 1)) throw new TypeError(key === 'miterLimit'
      ? 'Miter limit must be at least 1' : 'Stroke width must be positive');
    return [{ op: 'setStroke', stroke: { ...node.stroke, [key === 'strokeWidth' ? 'width' : 'miterLimit']: value } }];
  }
  if (node.type === 'rect') {
    if (key === 'radius') {
      if (value < 0 || value > Math.min(node.width, node.height) / 2) throw new TypeError('Corner radius must fit inside the rectangle');
      return [{ op: 'setCornerRadius', radius: value }];
    }
    const geometry = { type: 'rect' as const, x: node.x, y: node.y, width: node.width, height: node.height };
    if (!(key in geometry)) throw new TypeError('Field does not apply');
    const next = { ...geometry, [key]: value };
    if (next.width <= 0 || next.height <= 0) throw new TypeError('Width and height must be positive');
    const ops: NodeUpdateOp[] = [{ op: 'setGeometry', geometry: next }];
    const fit = Math.min(next.width, next.height) / 2;
    if (node.rx > fit || node.ry > fit) ops.push({ op: 'setCornerRadius', radius: quantize(Math.floor(fit * 1000) / 1000) });
    return ops;
  }
  if (node.type === 'ellipse' && (key === 'cx' || key === 'cy' || key === 'rx' || key === 'ry')) {
    if ((key === 'rx' || key === 'ry') && value <= 0) throw new TypeError('Radius must be positive');
    return [{ op: 'setGeometry', geometry: { type: 'ellipse', cx: node.cx, cy: node.cy, rx: node.rx, ry: node.ry, [key]: value } }];
  }
  if (node.type === 'line' && (key === 'x1' || key === 'y1' || key === 'x2' || key === 'y2')) {
    return [{ op: 'setGeometry', geometry: { type: 'line', x1: node.x1, y1: node.y1, x2: node.x2, y2: node.y2, [key]: value } }];
  }
  throw new TypeError('Field does not apply to this layer');
}
