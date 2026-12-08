import { instantiateComponentNodes, quantize, quantizeMatrix, type DesignSystemV1, type IconV1, type MatrixV1,
  type PaintV1, type ProjectV1, type SceneNodeV1, type SegmentV1, type Severity, type StrokeV1 } from '@iconforge/project-model';
import { nodeGeometryBounds } from '@iconforge/geometry';

export const STROKE_WIDTH_RULE = 'rule.stroke-width-mismatch';
export const SAFE_AREA_RULE = 'rule.safe-area';
export const STROKE_CAP_RULE = 'rule.stroke-cap-mismatch';
export const STROKE_JOIN_RULE = 'rule.stroke-join-mismatch';
export const STROKE_MITER_LIMIT_RULE = 'rule.stroke-miter-limit-mismatch';
export const GRID_ALIGNMENT_RULE = 'rule.grid-alignment';
export const CORNER_RADIUS_RULE = 'rule.corner-radius-mismatch';
export const DEFAULT_PAINT_RULE = 'rule.default-paint-token';
export const NAMING_RULE = 'rule.naming-pattern';
export const DUPLICATE_NAME_RULE = 'rule.duplicate-name';
export const OPEN_PATH_FILL_RULE = 'rule.open-path-fill';
export const IMPORT_CONVERTED_RULE = 'rule.import-converted';

/** Geometry is expected on half-unit grid lines; the tolerance absorbs quantization noise only. */
export const GRID_STEP = 0.5;
const EPSILON = 1e-9;
const GRID_TOLERANCE = 0.002;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A located, deterministic rule violation. `nodeId` is absent for icon-level rules (naming, duplicates). */
export interface RuleDiagnostic {
  code: string;
  severity: Exclude<Severity, 'off'>;
  iconId: string;
  nodeId?: string;
  /** Anchor index inside a path or polyline (start point = 0, then each segment end point). */
  segmentIndex?: number;
  message: string;
  /** Human text that says what to change; never parsed by machines. */
  remediation: string;
}

/** Exact primitive geometry for a `setGeometry` fix; structurally the commands package's `NodeGeometryV1`. */
export type RuleFixGeometry =
  | { type: 'rect'; x: number; y: number; width: number; height: number }
  | { type: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { type: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { type: 'polyline'; points: number[] };

/** Anchor edits for a `path.editSegments` fix; a structural subset of the commands package's `PathSegmentEditV1`. */
export type RuleFixPathEdit =
  | { op: 'setStart'; subpath: number; at: [number, number] }
  | { op: 'replaceSegment'; subpath: number; segment: number; with: SegmentV1 };

export type RuleFixProposal =
  | { type: 'node.update'; payload: { iconId: string; nodeId: string;
    ops: [{ op: 'setStroke'; stroke: StrokeV1 }] | [{ op: 'setFill'; fill: PaintV1 }]
    | [{ op: 'setCornerRadius'; radius: number }] | [{ op: 'setGeometry'; geometry: RuleFixGeometry }] } }
  | { type: 'path.editSegments'; payload: { iconId: string; nodeId: string; edits: RuleFixPathEdit[] } }
  | { type: 'selection.transform'; payload: { iconId: string; nodeIds: [string]; matrix: MatrixV1 } }
  | { type: 'icon.rename'; payload: { iconId: string; name: string } }
  /** Dismissal: the icon's rule override for the finding's own rule set to `off` (undoable like any edit). */
  | { type: 'icon.updateMetadata'; payload: { iconId: string; patch: { ruleOverrides: Partial<Record<string, Severity>> } } };

type Active = Exclude<Severity, 'off'>;
type Finding = Omit<RuleDiagnostic, 'severity' | 'iconId'> & {
  fix?: RuleFixProposal | null;
  /** One line saying why there is no automatic fix, for findings whose reason is not the generic one. */
  fixReason?: string;
  /** The fix only dismisses the finding on this icon (the UI labels it Dismiss, not Fix). */
  dismiss?: true;
};
type Leaf = Exclude<SceneNodeV1, { type: 'group' | 'instance' }>;

export interface RuleDefinition {
  code: string;
  defaultSeverity: Active;
  /** One-line statement of the rule, shown beside its severity setting. */
  description: string;
  check(project: ProjectV1, icon: IconV1): Finding[];
}

export interface RuleResult {
  diagnostic: RuleDiagnostic;
  fix: RuleFixProposal | null;
  /** Present exactly when `fix` is null: one visible line that says why there is no Fix button. */
  fixReason?: string;
  /** The fix is a dismissal (an `off` rule override on this icon), not a change to the drawing. */
  dismiss?: true;
}

interface LeafVisit {
  node: Leaf;
  /** The reported node: the leaf, or the outermost component instance containing it. */
  nodeId: string;
  /** Accumulated transform in icon space; null inside component instances. */
  matrix: MatrixV1 | null;
}

const IDENTITY: MatrixV1 = [1, 0, 0, 1, 0, 0];

function compose(parent: MatrixV1, child: MatrixV1): MatrixV1 {
  const [a, b, c, d, e, f] = parent;
  const [g, h, i, j, k, l] = child;
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

function visitLeaves(project: ProjectV1, icon: IconV1, visit: (leaf: LeafVisit) => void): void {
  const walk = (nodes: SceneNodeV1[], matrix: MatrixV1 | null, instanceId?: string): void => {
    for (const node of nodes) {
      if (!node.visible) continue;
      const own = matrix === null ? null : node.transform ? compose(matrix, node.transform) : matrix;
      if (node.type === 'group') walk(node.children, own, instanceId);
      else if (node.type === 'instance') walk(instantiateComponentNodes(project, node), null, instanceId ?? node.id);
      else visit({ node, nodeId: instanceId ?? node.id, matrix: own });
    }
  };
  walk(icon.nodes, IDENTITY);
}

function strokeOf(node: Leaf): StrokeV1 | undefined {
  return 'stroke' in node ? node.stroke : undefined;
}

function fillOf(node: Leaf): PaintV1 | undefined {
  return 'fill' in node ? node.fill : undefined;
}

/** The node a fix may edit: a visible-or-hidden leaf with no locked self or ancestor. */
function editableNode(icon: IconV1, nodeId: string): SceneNodeV1 | null {
  const find = (nodes: SceneNodeV1[], lockedParent: boolean): SceneNodeV1 | null => {
    for (const node of nodes) {
      if (node.id === nodeId) return lockedParent || node.locked ? null : node;
      if (node.type === 'group') {
        const found = find(node.children, lockedParent || node.locked);
        if (found) return found;
      }
    }
    return null;
  };
  return find(icon.nodes, false);
}

function strokeFix(icon: IconV1, nodeId: string, edit: (stroke: StrokeV1) => void): RuleFixProposal | null {
  const node = editableNode(icon, nodeId);
  if (!node || node.type === 'group' || node.type === 'instance' || !node.stroke) return null;
  const stroke = structuredClone(node.stroke);
  edit(stroke);
  return { type: 'node.update', payload: { iconId: icon.id, nodeId, ops: [{ op: 'setStroke', stroke }] } };
}

function strokeRule(code: string, description: string, issue: (project: ProjectV1, stroke: StrokeV1) =>
  { message: string; remediation: string; edit: (stroke: StrokeV1) => void } | null): RuleDefinition {
  return { code, defaultSeverity: 'warning', description, check(project, icon) {
    const findings: Finding[] = [];
    visitLeaves(project, icon, ({ node, nodeId }) => {
      const stroke = strokeOf(node);
      if (!stroke || stroke.paint.kind === 'none') return;
      const found = issue(project, stroke);
      if (found) findings.push({ code, nodeId, message: found.message, remediation: found.remediation,
        fix: strokeFix(icon, nodeId, found.edit) });
    });
    return findings;
  } };
}

const strokeWidthRule = strokeRule(STROKE_WIDTH_RULE, 'Painted strokes use the set stroke width.',
  (project, stroke) => {
    const expected = project.designSystem.stroke.width;
    return Math.abs(stroke.width - expected) > 0.001 ? {
      message: `Stroke width ${stroke.width} differs from set width ${expected}`,
      remediation: `Set the stroke width to ${expected}.`,
      edit: next => { next.width = expected; } } : null;
  });

function strokePropertyRule(code: string, property: 'cap' | 'join'): RuleDefinition {
  return strokeRule(code, `Painted strokes use the set stroke ${property}.`, (project, stroke) => {
    const expected = project.designSystem.stroke[property];
    return stroke[property] !== expected ? {
      message: `Stroke ${property} ${stroke[property]} differs from set ${property} ${expected}`,
      remediation: `Set the stroke ${property} to ${expected}.`,
      edit: next => { next[property] = expected as never; } } : null;
  });
}

const strokeMiterLimitRule = strokeRule(STROKE_MITER_LIMIT_RULE,
  'Mitered strokes use the set miter limit.', (project, stroke) => {
    const expected = project.designSystem.stroke.miterLimit;
    return stroke.join === 'miter' && Math.abs(stroke.miterLimit - expected) > 0.001 ? {
      message: `Stroke miter limit ${stroke.miterLimit} differs from set miter limit ${expected}`,
      remediation: `Set the stroke miter limit to ${expected}.`,
      edit: next => { next.miterLimit = expected; } } : null;
  });

function floorTo(value: number, places: number): number {
  const scale = 10 ** places;
  return Math.floor(value * scale + EPSILON) / scale;
}

/** A translate (and, when the shape cannot fit, uniform scale) that moves a node inside the safe area. */
function safeAreaMatrix(bounds: { minX: number; minY: number; maxX: number; maxY: number },
  area: { minX: number; minY: number; maxX: number; maxY: number }): MatrixV1 | null {
  const width = bounds.maxX - bounds.minX;
  const height = bounds.maxY - bounds.minY;
  const areaWidth = area.maxX - area.minX;
  const areaHeight = area.maxY - area.minY;
  if (areaWidth <= 0 || areaHeight <= 0) return null;
  const needsScale = width > areaWidth + EPSILON || height > areaHeight + EPSILON;
  const fit = needsScale ? floorTo(Math.min(areaWidth / width, areaHeight / height), 6) : 1;
  const axis = (min: number, max: number, areaMin: number, areaMax: number, scale: number): number | null => {
    const low = Math.ceil((areaMin - scale * min) * 1000 - EPSILON) / 1000;
    const high = Math.floor((areaMax - scale * max) * 1000 + EPSILON) / 1000;
    if (low > high) return null;
    const keepCentre = quantize((min + max) / 2 * (1 - scale));
    return Math.min(high, Math.max(low, keepCentre));
  };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const scale = needsScale ? fit - attempt * 0.001 : fit;
    if (scale <= 0) return null;
    const e = axis(bounds.minX, bounds.maxX, area.minX, area.maxX, scale);
    const f = axis(bounds.minY, bounds.maxY, area.minY, area.maxY, scale);
    if (e !== null && f !== null) return quantizeMatrix([scale, 0, 0, scale, e, f]);
    if (!needsScale) return null;
  }
  return null;
}

const safeAreaRule: RuleDefinition = {
  code: SAFE_AREA_RULE,
  defaultSeverity: 'warning',
  description: 'Visible geometry stays inside the set safe area.',
  check(project, icon) {
    const [x, y, width, height] = icon.viewBox;
    const { left, right, top, bottom } = project.designSystem.safeArea;
    const area = { minX: x + left, maxX: x + width - right, minY: y + top, maxY: y + height - bottom };
    return icon.nodes.flatMap((node): Finding[] => {
      const bounds = nodeGeometryBounds(project, node);
      if (!bounds || (bounds.minX >= area.minX - EPSILON && bounds.maxX <= area.maxX + EPSILON
        && bounds.minY >= area.minY - EPSILON && bounds.maxY <= area.maxY + EPSILON)) return [];
      const matrix = editableNode(icon, node.id) ? safeAreaMatrix(bounds, area) : null;
      return [{ code: SAFE_AREA_RULE, nodeId: node.id,
        message: 'Visible geometry crosses the set safe area',
        remediation: matrix && matrix[0] !== 1
          ? 'Scale the shape down and move it inside the safe area.'
          : 'Move the shape inside the safe area.',
        fix: matrix ? { type: 'selection.transform', payload: { iconId: icon.id, nodeIds: [node.id], matrix } } : null }];
    });
  },
};

function offGrid(value: number): boolean {
  const steps = value / GRID_STEP;
  return Math.abs(steps - Math.round(steps)) * GRID_STEP > GRID_TOLERANCE;
}

function snap(value: number): number {
  return quantize(Math.round(value / GRID_STEP) * GRID_STEP);
}

function leafAnchors(node: Leaf, matrix: MatrixV1): { points: [number, number][]; indexed: boolean } | null {
  const [a, b, c, d, e, f] = matrix;
  // Rotated or skewed geometry cannot sit on the grid by construction; only axis-aligned shapes are checked.
  if (Math.abs(b) > EPSILON || Math.abs(c) > EPSILON) return null;
  const at = (px: number, py: number): [number, number] => [a * px + e, d * py + f];
  if (node.type === 'rect') {
    return { indexed: false, points: [at(node.x, node.y), at(node.x + node.width, node.y + node.height)] };
  }
  if (node.type === 'ellipse') {
    return { indexed: false, points: [at(node.cx - node.rx, node.cy - node.ry), at(node.cx + node.rx, node.cy + node.ry)] };
  }
  if (node.type === 'line') return { indexed: false, points: [at(node.x1, node.y1), at(node.x2, node.y2)] };
  if (node.type === 'polyline') {
    const points: [number, number][] = [];
    for (let index = 0; index + 1 < node.points.length; index += 2) points.push(at(node.points[index]!, node.points[index + 1]!));
    return { indexed: true, points };
  }
  const points: [number, number][] = [];
  for (const subpath of node.path) {
    points.push(at(subpath.start[0], subpath.start[1]));
    for (const segment of subpath.segments) points.push(at(segment.to[0], segment.to[1]));
  }
  return { indexed: true, points };
}

const LOCKED_REASON = 'The layer is locked; unlock it to snap its points.';
const PATH_FIX_LIMIT = 4096;

type GridPlan = { fix: RuleFixProposal } | { reason: string };

/**
 * Snap every off-grid anchor of a leaf to the grid as one command, in the leaf's own coordinates. The node's accumulated
 * transform is axis-aligned here (`leafAnchors` skips anything else), so each axis maps independently. A path anchor
 * carries its Bezier handles along, so the curve keeps its shape. Locked layers, collapsing shapes and snaps that a
 * transform scale cannot reproduce exactly produce a reason instead of a fix.
 */
function gridFix(icon: IconV1, node: Leaf, nodeId: string, matrix: MatrixV1): GridPlan {
  if (!editableNode(icon, nodeId)) return { reason: LOCKED_REASON };
  const [a, , , d, e, f] = matrix;
  if (Math.abs(a) < 1e-6 || Math.abs(d) < 1e-6) return { reason: 'The layer is scaled to nothing, so its points cannot be snapped.' };
  /** The local coordinate whose world position is the nearest grid line. */
  const fitX = (local: number): number => quantize((snap(a * local + e) - e) / a);
  const fitY = (local: number): number => quantize((snap(d * local + f) - f) / d);
  const onGrid = (x: number, y: number): boolean => !offGrid(a * x + e) && !offGrid(d * y + f);
  const inexact = { reason: 'The layer\'s scale cannot place these points exactly on the grid; move them by hand.' };
  const collapse = { reason: 'Snapping would collapse this shape; move its points by hand.' };
  const update = (geometry: RuleFixGeometry): GridPlan => ({ fix: { type: 'node.update',
    payload: { iconId: icon.id, nodeId, ops: [{ op: 'setGeometry', geometry }] } } });
  if (node.type === 'rect') {
    const x = fitX(node.x);
    const y = fitY(node.y);
    const width = quantize(fitX(node.x + node.width) - x);
    const height = quantize(fitY(node.y + node.height) - y);
    if (width <= 0 || height <= 0) return collapse;
    if (!onGrid(x, y) || !onGrid(x + width, y + height)) return inexact;
    if (node.rx > width / 2 || node.ry > height / 2) {
      return { reason: 'Snapping would shrink the rectangle below its corner radius; adjust it by hand.' };
    }
    return update({ type: 'rect', x, y, width, height });
  }
  if (node.type === 'ellipse') {
    const left = fitX(node.cx - node.rx);
    let right = fitX(node.cx + node.rx);
    const top = fitY(node.cy - node.ry);
    let bottom = fitY(node.cy + node.ry);
    // A circle stays a circle: snap its left and top edges and its diameter, instead of each edge independently.
    if (node.rx === node.ry && Math.abs(Math.abs(a) - Math.abs(d)) < EPSILON) {
      const diameter = snap(2 * node.rx * Math.abs(a)) / Math.abs(a);
      right = quantize(left + diameter);
      bottom = quantize(top + diameter);
    }
    const rx = quantize((right - left) / 2);
    const ry = quantize((bottom - top) / 2);
    if (rx <= 0 || ry <= 0) return collapse;
    if (!onGrid(left, top) || !onGrid(right, bottom)) return inexact;
    return update({ type: 'ellipse', cx: quantize((left + right) / 2), cy: quantize((top + bottom) / 2), rx, ry });
  }
  if (node.type === 'line') {
    const next = { x1: fitX(node.x1), y1: fitY(node.y1), x2: fitX(node.x2), y2: fitY(node.y2) };
    if (next.x1 === next.x2 && next.y1 === next.y2) return collapse;
    if (!onGrid(next.x1, next.y1) || !onGrid(next.x2, next.y2)) return inexact;
    return update({ type: 'line', ...next });
  }
  if (node.type === 'polyline') {
    const points: number[] = [];
    for (let index = 0; index + 1 < node.points.length; index += 2) {
      const x = fitX(node.points[index]!);
      const y = fitY(node.points[index + 1]!);
      if (!onGrid(x, y)) return inexact;
      points.push(x, y);
    }
    return update({ type: 'polyline', points });
  }
  const edits: RuleFixPathEdit[] = [];
  for (const [subpathIndex, subpath] of node.path.entries()) {
    const moveTo = (point: [number, number]): [number, number] => [fitX(point[0]), fitY(point[1])];
    const start = moveTo(subpath.start);
    if (!onGrid(start[0], start[1])) return inexact;
    if (start[0] !== subpath.start[0] || start[1] !== subpath.start[1]) {
      edits.push({ op: 'setStart', subpath: subpathIndex, at: start });
    }
    let previous = subpath.start;
    let previousNext = start;
    for (const [segmentIndex, segment] of subpath.segments.entries()) {
      const to = moveTo(segment.to);
      if (!onGrid(to[0], to[1])) return inexact;
      const shiftFrom = (point: [number, number], origin: [number, number], moved: [number, number]): [number, number] =>
        [quantize(point[0] + moved[0] - origin[0]), quantize(point[1] + moved[1] - origin[1])];
      let next: SegmentV1;
      if (segment.k === 'L') next = { k: 'L', to };
      else if (segment.k === 'Q') {
        const mid: [number, number] = [(previousNext[0] - previous[0] + to[0] - segment.to[0]) / 2,
          (previousNext[1] - previous[1] + to[1] - segment.to[1]) / 2];
        next = { k: 'Q', c: [quantize(segment.c[0] + mid[0]), quantize(segment.c[1] + mid[1])], to };
      } else {
        next = { k: 'C', c1: shiftFrom(segment.c1, previous, previousNext), c2: shiftFrom(segment.c2, segment.to, to), to };
      }
      if (canonicalSegment(next) !== canonicalSegment(segment)) {
        edits.push({ op: 'replaceSegment', subpath: subpathIndex, segment: segmentIndex, with: next });
      }
      previous = segment.to;
      previousNext = to;
    }
  }
  if (!edits.length) return inexact;
  if (edits.length > PATH_FIX_LIMIT) return { reason: 'Too many points to snap in one step; move them by hand.' };
  return { fix: { type: 'path.editSegments', payload: { iconId: icon.id, nodeId, edits } } };
}

function canonicalSegment(segment: SegmentV1): string {
  return JSON.stringify(segment);
}

const gridAlignmentRule: RuleDefinition = {
  code: GRID_ALIGNMENT_RULE,
  defaultSeverity: 'info',
  description: `Anchor points and shape edges sit on the ${GRID_STEP}-unit grid.`,
  check(project, icon) {
    const findings: Finding[] = [];
    visitLeaves(project, icon, ({ node, nodeId, matrix }) => {
      if (matrix === null) return;
      const anchors = leafAnchors(node, matrix);
      if (!anchors) return;
      const off = anchors.points.flatMap((point, index) =>
        offGrid(point[0]) || offGrid(point[1]) ? [{ point, index }] : []);
      if (!off.length) return;
      const first = off[0]!;
      const [fx, fy] = first.point;
      const plan = gridFix(icon, node, nodeId, matrix);
      const [, , width, height] = icon.viewBox;
      const { grid } = project.designSystem;
      // Coordinates are in the icon's own units; say so when its canvas is not the set grid.
      const units = width === grid.width && height === grid.height ? '' : `, in this icon's own ${width} \u00d7 ${height} canvas`;
      findings.push({ code: GRID_ALIGNMENT_RULE, nodeId,
        ...(anchors.indexed ? { segmentIndex: first.index } : {}),
        message: `${off.length} ${off.length === 1 ? 'point is' : 'points are'} off the ${GRID_STEP}-unit grid, first at (${quantize(fx)}, ${quantize(fy)})${units}`,
        remediation: `Move the point to (${snap(fx)}, ${snap(fy)}) or the nearest grid line.`,
        fix: 'fix' in plan ? plan.fix : null, ...('reason' in plan ? { fixReason: plan.reason } : {}) });
    });
    return findings;
  },
};

/** The radius a rectangle should have under the set corner policy (clamped to fit its size). */
export function expectedCornerRadius(designSystem: Pick<DesignSystemV1, 'cornerRadius'>,
  rect: { width: number; height: number }): number {
  return quantize(Math.min(designSystem.cornerRadius, Math.min(rect.width, rect.height) / 2));
}

/**
 * Whether a rectangle's rounding departs from the set corner policy. A radius of exactly 0 is a deliberate square
 * shape (the editor offers square and rounded rectangles separately), so only rounded rectangles are held to the policy.
 */
export function cornerRadiusNeedsPolicy(designSystem: Pick<DesignSystemV1, 'cornerRadius'>,
  rect: { width: number; height: number; rx: number; ry: number }): boolean {
  if (rect.rx === 0 && rect.ry === 0) return false;
  const expected = expectedCornerRadius(designSystem, rect);
  return Math.abs(rect.rx - expected) > 0.001 || Math.abs(rect.ry - expected) > 0.001;
}

const cornerRadiusRule: RuleDefinition = {
  code: CORNER_RADIUS_RULE,
  defaultSeverity: 'warning',
  description: 'Rounded rectangles use the set corner radius (clamped to fit); square rectangles are left alone.',
  check(project, icon) {
    const findings: Finding[] = [];
    visitLeaves(project, icon, ({ node, nodeId }) => {
      if (node.type !== 'rect') return;
      if (!cornerRadiusNeedsPolicy(project.designSystem, node)) return;
      const expected = expectedCornerRadius(project.designSystem, node);
      const editable = editableNode(icon, nodeId);
      findings.push({ code: CORNER_RADIUS_RULE, nodeId,
        message: node.rx === node.ry
          ? `Corner radius ${node.rx} differs from set corner radius ${expected}`
          : `Corner radii ${node.rx} and ${node.ry} differ from set corner radius ${expected}`,
        remediation: `Set the corner radius to ${expected}.`,
        fix: editable && editable.type === 'rect' && expected <= Math.min(node.width, node.height) / 2
          ? { type: 'node.update', payload: { iconId: icon.id, nodeId, ops: [{ op: 'setCornerRadius', radius: expected }] } }
          : null });
    });
    return findings;
  },
};

/** Whether a painted fill or stroke follows the default-colour policy; secondary (duotone) layers are exempt. */
export function paintFollowsPolicy(designSystem: Pick<DesignSystemV1, 'defaultPaintToken'>,
  paint: PaintV1, role: 'primary' | 'secondary' | undefined): boolean {
  return paint.kind === 'none' || role === 'secondary'
    || (paint.kind === 'token' && paint.token === designSystem.defaultPaintToken);
}

function describePaint(paint: PaintV1): string {
  return paint.kind === 'color' ? `colour ${paint.value}` : paint.kind === 'token' ? `token ${paint.token}` : 'none';
}

const defaultPaintRule: RuleDefinition = {
  code: DEFAULT_PAINT_RULE,
  defaultSeverity: 'info',
  description: 'Fills and strokes use the set default colour token.',
  check(project, icon) {
    const token = project.designSystem.defaultPaintToken;
    const findings: Finding[] = [];
    visitLeaves(project, icon, ({ node, nodeId }) => {
      const fill = fillOf(node);
      if (fill && !paintFollowsPolicy(project.designSystem, fill, node.role)) {
        const editable = editableNode(icon, nodeId);
        findings.push({ code: DEFAULT_PAINT_RULE, nodeId,
          message: `Fill uses ${describePaint(fill)} instead of the default token ${token}`,
          remediation: `Use the ${token} token for this fill.`,
          fix: editable && editable.id === node.id
            ? { type: 'node.update', payload: { iconId: icon.id, nodeId,
              ops: [{ op: 'setFill', fill: { kind: 'token', token } }] } } : null });
      }
      const stroke = strokeOf(node);
      if (stroke && !paintFollowsPolicy(project.designSystem, stroke.paint, node.role)) {
        findings.push({ code: DEFAULT_PAINT_RULE, nodeId,
          message: `Stroke uses ${describePaint(stroke.paint)} instead of the default token ${token}`,
          remediation: `Use the ${token} token for this stroke.`,
          fix: editableNode(icon, nodeId)?.id === node.id
            ? strokeFix(icon, nodeId, next => { next.paint = { kind: 'token', token }; }) : null });
      }
    });
    return findings;
  },
};

const openPathFillRule: RuleDefinition = {
  code: OPEN_PATH_FILL_RULE,
  defaultSeverity: 'warning',
  description: 'Filled paths are closed, so the fill does not depend on implicit closing.',
  check(project, icon) {
    const findings: Finding[] = [];
    visitLeaves(project, icon, ({ node, nodeId }) => {
      const fill = fillOf(node);
      if (!fill || fill.kind === 'none') return;
      const open = node.type === 'path' ? node.path.some(subpath => !subpath.closed)
        : node.type === 'polyline' ? !node.closed : false;
      if (open) findings.push({ code: OPEN_PATH_FILL_RULE, nodeId,
        message: 'An open path has a fill, so the renderer closes it implicitly',
        remediation: 'Close the path, or remove its fill and keep only the stroke.', fix: null });
    });
    return findings;
  },
};

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/g, '');
}

const namingRule: RuleDefinition = {
  code: NAMING_RULE,
  defaultSeverity: 'warning',
  description: 'Icon names and aliases follow the set naming pattern and avoid reserved names.',
  check(project, icon) {
    const reserved = new Set(project.designSystem.naming.reserved);
    const taken = new Set(project.icons.map(other => other.name));
    const findings: Finding[] = [];
    const labelled = [{ value: icon.name, label: 'Icon name' }, ...icon.aliases.map(alias => ({ value: alias, label: 'Alias' }))];
    for (const { value, label } of labelled) {
      const badPattern = !SLUG.test(value) || value.length > 64;
      if (!badPattern && !reserved.has(value)) continue;
      let fix: RuleFixProposal | null = null;
      if (label === 'Icon name') {
        const candidate = badPattern ? slugify(value) : `${value}-icon`;
        if (candidate && SLUG.test(candidate) && candidate.length <= 64 && !reserved.has(candidate)
          && !taken.has(candidate)) fix = { type: 'icon.rename', payload: { iconId: icon.id, name: candidate } };
      }
      findings.push({ code: NAMING_RULE,
        message: badPattern
          ? `${label} "${value}" does not match the ${project.designSystem.naming.pattern} naming pattern`
          : `${label} "${value}" is a reserved name`,
        remediation: badPattern
          ? `Use lower-case words joined by hyphens, for example "${slugify(value) || 'icon'}".`
          : 'Choose a different name; reserved names cannot be used for icons.', fix });
    }
    return findings;
  },
};

const duplicateNameRule: RuleDefinition = {
  code: DUPLICATE_NAME_RULE,
  defaultSeverity: 'error',
  description: 'Every icon name and alias is unique across the set.',
  check(project, icon) {
    const findings: Finding[] = [];
    const own = new Set<string>();
    for (const value of [icon.name, ...icon.aliases]) {
      if (own.has(value)) {
        findings.push({ code: DUPLICATE_NAME_RULE, message: `"${value}" is repeated on this icon`,
          remediation: 'Remove the repeated alias.', fix: null });
        continue;
      }
      own.add(value);
      const other = project.icons.find(candidate => candidate.id !== icon.id
        && (candidate.name === value || candidate.aliases.includes(value)));
      if (other) findings.push({ code: DUPLICATE_NAME_RULE,
        message: `"${value}" is also used by icon "${other.name}"`,
        remediation: 'Rename the icon or remove the alias so every name and alias is unique.', fix: null });
    }
    return findings;
  },
};

const CONVERSION_NOTES: Record<string, string> = { 'import.converted.gradient-to-flat': 'converted from gradient' };

/**
 * ADR-028: an icon whose original SVG needed a lossy conversion on import (recorded on its provenance) carries an
 * info finding until someone checks it and dismisses it; the original file stays in the project.
 */
const importConvertedRule: RuleDefinition = {
  code: IMPORT_CONVERTED_RULE,
  defaultSeverity: 'info',
  description: 'Icons changed on import (for example a gradient replaced by a flat colour) are reviewed once.',
  check(project, icon) {
    const notes = [...new Set(project.provenance.filter(record => icon.provenanceIds.includes(record.id))
      .flatMap(record => record.conversions ?? []).map(code => CONVERSION_NOTES[code]).filter((note): note is string => !!note))];
    if (!notes.length) return [];
    return [{ code: IMPORT_CONVERTED_RULE, message: `Imported icon ${notes.join(' and ')}`,
      remediation: 'Check the colours, then dismiss this note. The original file is kept in the project.', dismiss: true,
      fix: { type: 'icon.updateMetadata', payload: { iconId: icon.id,
        patch: { ruleOverrides: { ...icon.ruleOverrides, [IMPORT_CONVERTED_RULE]: 'off' } } } } }];
  },
};

export const RULES: readonly RuleDefinition[] = [strokeWidthRule,
  strokePropertyRule(STROKE_CAP_RULE, 'cap'), strokePropertyRule(STROKE_JOIN_RULE, 'join'),
  strokeMiterLimitRule, safeAreaRule, gridAlignmentRule, cornerRadiusRule, defaultPaintRule,
  namingRule, duplicateNameRule, openPathFillRule, importConvertedRule];

export const RULE_CODES: readonly string[] = RULES.map(rule => rule.code);

export function isRuleCode(code: string): boolean { return RULE_CODES.includes(code); }

/** The severity in force for a rule on an icon: icon override, then set policy, then the rule default. */
export function effectiveSeverity(project: ProjectV1, icon: IconV1, rule: RuleDefinition): Severity {
  return icon.ruleOverrides?.[rule.code] ?? project.designSystem.severities[rule.code] ?? rule.defaultSeverity;
}

function lockedNode(icon: IconV1, nodeId: string): boolean {
  const find = (nodes: SceneNodeV1[], lockedParent: boolean): boolean | null => {
    for (const node of nodes) {
      if (node.id === nodeId) return lockedParent || node.locked;
      if (node.type === 'group') {
        const found = find(node.children, lockedParent || node.locked);
        if (found !== null) return found;
      }
    }
    return null;
  };
  return find(icon.nodes, false) === true;
}

/** Why a finding has no Fix button when its rule gave no specific reason: a locked layer, else a manual change. */
function genericFixReason(icon: IconV1, nodeId: string | undefined): string {
  return nodeId !== undefined && lockedNode(icon, nodeId)
    ? 'The layer is locked; unlock it to apply a fix.'
    : 'No automatic fix for this one; make the change by hand.';
}

/** Diagnostics with their current fix proposals, in registry order then scene order (deterministic). */
export function evaluateIconRules(project: ProjectV1, icon: IconV1): RuleResult[] {
  return RULES.flatMap(rule => {
    const severity = effectiveSeverity(project, icon, rule);
    if (severity === 'off') return [];
    return rule.check(project, icon).map(({ fix, fixReason, dismiss, ...finding }): RuleResult => ({
      diagnostic: { ...finding, severity, iconId: icon.id }, fix: fix ?? null,
      ...(fix ? {} : { fixReason: fixReason ?? genericFixReason(icon, finding.nodeId) }), ...(fix && dismiss ? { dismiss } : {}) }));
  });
}

/** Deterministic, read-only diagnostics with a scene location for each violation. */
export function validateIconRules(project: ProjectV1, icon: IconV1): RuleDiagnostic[] {
  return evaluateIconRules(project, icon).map(result => result.diagnostic);
}

function sameDiagnostic(left: RuleDiagnostic, right: RuleDiagnostic): boolean {
  return left.code === right.code && left.nodeId === right.nodeId && left.message === right.message
    && left.severity === right.severity && left.segmentIndex === right.segmentIndex
    && left.remediation === right.remediation && left.iconId === right.iconId;
}

/** A typed command proposal for a diagnostic that is still current in this project snapshot. */
export function proposeRuleFix(project: ProjectV1, diagnostic: RuleDiagnostic): RuleFixProposal | null {
  const icon = project.icons.find(candidate => candidate.id === diagnostic.iconId);
  if (!icon) return null;
  const match = evaluateIconRules(project, icon).find(result => sameDiagnostic(result.diagnostic, diagnostic));
  return match?.fix ? structuredClone(match.fix) : null;
}

/** Use only with a diagnostic returned by validateIconRules for this same project snapshot. */
export function proposeFixForValidatedDiagnostic(project: ProjectV1, diagnostic: RuleDiagnostic): RuleFixProposal | null {
  return proposeRuleFix(project, diagnostic);
}
