import { booleanOperand, strokePathOf } from '@iconforge/geometry';
import type { IconV1, PathDataV1, SceneNodeV1, UUID } from '@iconforge/project-model';
import { findNodePath, hasLockedAncestor, nodeArrayAt, removalOrder } from './scene-path.js';
import type { StructuralPatch } from './project.js';

export type BooleanOpV1 = 'union' | 'subtract' | 'intersect' | 'exclude';
export const BOOLEAN_OPS: readonly BooleanOpV1[] = ['union', 'subtract', 'intersect', 'exclude'];
// A change to a filled shape (post-V1 "Weight" and "Roundness" for filled icons): `offset` grows (positive) or shrinks
// (negative) the shape by `distance` icon units with the given corner join; `round` rounds every corner to `radius`.
// (Line comments, so the text stays out of the generated command schema that ships in the WebMCP chunk.)
export type ReshapeOpV1 =
  | { kind: 'offset'; distance: number; join: 'miter' | 'round' | 'bevel' }
  | { kind: 'round'; radius: number };
/** Largest offset distance or corner radius, in icon units (the engine refuses larger ones too). */
export const MAX_RESHAPE_DISTANCE = 1024;
/** Upper bound for the journalled source text of `source.replaceIcon`. */
export const MAX_SOURCE_BYTES = 256 * 1024;

export interface NodeEdit {
  patches: StructuralPatch[];
  inversePatches: StructuralPatch[];
  count: { added: number; updated: number; removed: number };
  changedIds: UUID[];
}

function invert(patch: StructuralPatch): StructuralPatch {
  if (patch.op === 'replace') return { op: 'replace', path: patch.path, before: patch.after, after: patch.before };
  return { op: patch.op === 'insert' ? 'remove' : 'insert', path: patch.path, value: patch.value };
}

/** The inverse of a patch sequence applies the inverted patches in reverse order. */
function inverseOf(patches: readonly StructuralPatch[]): StructuralPatch[] {
  return patches.map(invert).reverse();
}

function usedByVariant(icon: IconV1, ids: readonly UUID[]): boolean {
  return icon.variants.some(variant => variant.overrides.some(override => ids.includes(override.nodeId)));
}

function isPath(value: unknown): value is PathDataV1 {
  return Array.isArray(value) && value.length > 0 && value.every(subpath => subpath && subpath.closed === true
    && Array.isArray(subpath.segments) && subpath.segments.length > 0);
}

function resolvePaths(icon: IconV1, ids: readonly UUID[], code: string): string[][] {
  return ids.map(id => {
    const path = findNodePath(icon, id);
    if (!path) throw new TypeError('node.not-found');
    if (hasLockedAncestor(icon, path)) throw new TypeError(`${code}.locked-parent`);
    return path;
  });
}

/** `node.boolean`: the engine's quantized result (carried in the payload) replaces the operands, back-most position. */
export function booleanEdit(icon: IconV1, copy: IconV1, iconIndex: number, payload: {
  nodeIds: UUID[]; op: BooleanOpV1; resultId: UUID; result: PathDataV1;
}): NodeEdit {
  const ids = payload.nodeIds;
  if (ids.length < 2 || new Set(ids).size !== ids.length || !BOOLEAN_OPS.includes(payload.op)) {
    throw new TypeError('node.boolean.invalid-targets');
  }
  const paths = resolvePaths(icon, ids, 'node.boolean');
  const parent = paths[0]!.slice(0, -1);
  if (paths.some(path => path.length !== parent.length + 1 || parent.some((part, offset) => path[offset] !== part))) {
    throw new TypeError('node.boolean.not-siblings');
  }
  const container = nodeArrayAt(copy, parent);
  const sorted = paths.map(path => Number(path.at(-1))).sort((left, right) => left - right);
  const operands = sorted.map(index => container[index]!);
  if (operands.some(node => node.locked)) throw new TypeError('node.boolean.locked');
  if (operands.some(node => booleanOperand(node) === null)) throw new TypeError('boolean.invalid-input');
  if (usedByVariant(icon, ids)) throw new TypeError('node.boolean.in-use');
  if (!isPath(payload.result)) throw new TypeError('boolean.unsupported-geometry');
  const first = operands[0] as Extract<SceneNodeV1, { type: 'rect' | 'ellipse' | 'path' | 'polyline' }>;
  const result: SceneNodeV1 = { id: payload.resultId, type: 'path', visible: first.visible, locked: false,
    ...(first.name === undefined ? {} : { name: first.name }),
    ...(first.opacity === undefined ? {} : { opacity: first.opacity }),
    ...(first.role === undefined ? {} : { role: first.role }),
    path: structuredClone(payload.result), fillRule: 'nonzero', ...(first.fill === undefined ? {} : { fill: first.fill }) };
  const base = ['icons', String(iconIndex), ...parent];
  const patches: StructuralPatch[] = [...sorted].reverse().map(index => {
    container.splice(index, 1);
    return { op: 'remove' as const, path: [...base, String(index)], value: operands[sorted.indexOf(index)]! };
  });
  container.splice(sorted[0]!, 0, result);
  patches.push({ op: 'insert', path: [...base, String(sorted[0]!)], value: result });
  return { patches, inversePatches: inverseOf(patches), count: { added: 1, updated: 0, removed: operands.length },
    changedIds: [icon.id, result.id, ...ids] };
}

/** `node.outlineStroke`: each stroked node's outline (from the engine, in the payload) becomes a filled path. */
export function outlineEdit(icon: IconV1, copy: IconV1, iconIndex: number, payload: {
  nodeIds: UUID[]; resultIds: UUID[]; results: PathDataV1[];
}): NodeEdit {
  const ids = payload.nodeIds;
  if (!ids.length || new Set(ids).size !== ids.length || payload.resultIds.length !== ids.length
    || new Set(payload.resultIds).size !== ids.length || !Array.isArray(payload.results) || payload.results.length !== ids.length) {
    throw new TypeError('node.outlineStroke.invalid-targets');
  }
  const paths = resolvePaths(icon, ids, 'node.outlineStroke');
  if (usedByVariant(icon, ids)) throw new TypeError('node.outlineStroke.in-use');
  const order = paths.map((path, position) => ({ path, position })).sort((left, right) => removalOrder(left.path, right.path));
  const patches: StructuralPatch[] = [];
  for (const { path, position } of order) {
    const container = nodeArrayAt(copy, path.slice(0, -1));
    const index = Number(path.at(-1));
    const before = container[index]!;
    if (before.locked) throw new TypeError('node.outlineStroke.locked');
    const stroke = 'stroke' in before ? before.stroke : undefined;
    if (!stroke || stroke.paint.kind === 'none' || strokePathOf(before) === null) throw new TypeError('node.outlineStroke.no-stroke');
    if (stroke.dash?.length) throw new TypeError('node.outlineStroke.dash-unsupported');
    const outline = payload.results[position];
    if (!isPath(outline)) throw new TypeError('node.outlineStroke.result-invalid');
    const result: SceneNodeV1 = { id: payload.resultIds[position]!, type: 'path', visible: before.visible, locked: false,
      ...(before.name === undefined ? {} : { name: before.name }),
      ...(before.opacity === undefined ? {} : { opacity: before.opacity }),
      ...(before.transform === undefined ? {} : { transform: before.transform }),
      ...(before.role === undefined ? {} : { role: before.role }),
      path: structuredClone(outline), fillRule: 'nonzero', fill: stroke.paint };
    const base = ['icons', String(iconIndex), ...path.slice(0, -1)];
    const filled = 'fill' in before && before.fill !== undefined && before.fill.kind !== 'none';
    if (filled) {
      // The fill keeps its own layer; the outlined stroke sits directly above it.
      const { stroke: _stroke, ...fillOnly } = before as SceneNodeV1 & { stroke?: unknown };
      container[index] = fillOnly as SceneNodeV1;
      container.splice(index + 1, 0, result);
      patches.push({ op: 'replace', path: [...base, String(index)], before, after: fillOnly },
        { op: 'insert', path: [...base, String(index + 1)], value: result });
    } else {
      container[index] = result;
      patches.push({ op: 'replace', path: [...base, String(index)], before, after: result });
    }
  }
  return { patches, inversePatches: inverseOf(patches),
    count: { added: payload.resultIds.length, updated: 0, removed: 0 },
    changedIds: [icon.id, ...ids, ...payload.resultIds] };
}

function nodeIds(nodes: readonly SceneNodeV1[], into = new Map<UUID, SceneNodeV1>()): Map<UUID, SceneNodeV1> {
  for (const node of nodes) {
    into.set(node.id, node);
    if (node.type === 'group') nodeIds(node.children, into);
  }
  return into;
}

/** `source.replaceIcon`: the importer's reconciled scene replaces the icon's nodes and viewBox atomically. */
export function sourceEdit(icon: IconV1, copy: IconV1, iconIndex: number, payload: {
  source: string; idHints: UUID[]; viewBox: IconV1['viewBox']; nodes: SceneNodeV1[];
}): NodeEdit {
  if (typeof payload.source !== 'string' || payload.source.length > MAX_SOURCE_BYTES) throw new TypeError('source.replaceIcon.source-invalid');
  if (!Array.isArray(payload.nodes) || !Array.isArray(payload.idHints) || new Set(payload.idHints).size !== payload.idHints.length) {
    throw new TypeError('source.replaceIcon.invalid');
  }
  if (icon.variants.length) throw new TypeError('source.replaceIcon.variants-unsupported');
  const before = nodeIds(icon.nodes);
  const after = nodeIds(payload.nodes);
  if (payload.idHints.some(id => !before.has(id) || !after.has(id))) throw new TypeError('source.replaceIcon.hint-mismatch');
  // A node keeping an existing id must be declared as a hint, so reconciliation is always explicit.
  if ([...after.keys()].some(id => before.has(id) && !payload.idHints.includes(id))) throw new TypeError('source.replaceIcon.hint-mismatch');
  const hinted = new Set(payload.idHints);
  if ([...before.values()].some(node => node.locked && !hinted.has(node.id))) throw new TypeError('source.replaceIcon.locked');
  const base = ['icons', String(iconIndex), 'nodes'];
  const nextNodes = structuredClone(payload.nodes);
  const patches: StructuralPatch[] = [];
  if (JSON.stringify(icon.viewBox) !== JSON.stringify(payload.viewBox)) {
    copy.viewBox = [...payload.viewBox] as IconV1['viewBox'];
    patches.push({ op: 'replace', path: ['icons', String(iconIndex), 'viewBox'], before: icon.viewBox, after: copy.viewBox });
  }
  for (let index = icon.nodes.length - 1; index >= 0; index--) {
    patches.push({ op: 'remove', path: [...base, String(index)], value: icon.nodes[index]! });
  }
  nextNodes.forEach((node, index) => patches.push({ op: 'insert', path: [...base, String(index)], value: node }));
  copy.nodes = nextNodes;
  return { patches, inversePatches: inverseOf(patches),
    count: { added: nextNodes.length, updated: 0, removed: icon.nodes.length },
    changedIds: [icon.id, ...after.keys()] };
}

function validReshapeOp(op: ReshapeOpV1): boolean {
  if (!op || typeof op !== 'object') return false;
  if (op.kind === 'offset') {
    return Number.isFinite(op.distance) && op.distance !== 0 && Math.abs(op.distance) <= MAX_RESHAPE_DISTANCE
      && (op.join === 'miter' || op.join === 'round' || op.join === 'bevel');
  }
  return op.kind === 'round' && Number.isFinite(op.radius) && op.radius > 0 && op.radius <= MAX_RESHAPE_DISTANCE;
}

/**
 * `node.reshapeFill`: each closed, unstroked filled shape is replaced in place, same id and layer position, by the
 * engine's offset or rounded outline (in the payload, in icon coordinates, so any transform is baked in).
 */
export function reshapeEdit(icon: IconV1, copy: IconV1, iconIndex: number, payload: {
  nodeIds: UUID[]; op: ReshapeOpV1; results: PathDataV1[];
}): NodeEdit {
  const ids = payload.nodeIds;
  if (!ids.length || new Set(ids).size !== ids.length || !Array.isArray(payload.results) || payload.results.length !== ids.length) {
    throw new TypeError('node.reshapeFill.invalid-targets');
  }
  if (!validReshapeOp(payload.op)) throw new TypeError('node.reshapeFill.invalid-op');
  const paths = resolvePaths(icon, ids, 'node.reshapeFill');
  if (usedByVariant(icon, ids)) throw new TypeError('node.reshapeFill.in-use');
  const patches: StructuralPatch[] = [];
  paths.forEach((path, position) => {
    const container = nodeArrayAt(copy, path.slice(0, -1));
    const index = Number(path.at(-1));
    const before = container[index]!;
    if (before.locked) throw new TypeError('node.reshapeFill.locked');
    if (booleanOperand(before) === null) throw new TypeError('node.reshapeFill.invalid-input');
    const result = payload.results[position];
    if (!isPath(result)) throw new TypeError('node.reshapeFill.result-invalid');
    const shape = before as Extract<SceneNodeV1, { type: 'rect' | 'ellipse' | 'path' | 'polyline' }>;
    const after: SceneNodeV1 = { id: shape.id, type: 'path', visible: shape.visible, locked: false,
      ...(shape.name === undefined ? {} : { name: shape.name }),
      ...(shape.opacity === undefined ? {} : { opacity: shape.opacity }),
      ...(shape.role === undefined ? {} : { role: shape.role }),
      path: structuredClone(result), fillRule: 'nonzero', ...(shape.fill === undefined ? {} : { fill: shape.fill }) };
    container[index] = after;
    patches.push({ op: 'replace', path: ['icons', String(iconIndex), ...path], before, after });
  });
  return { patches, inversePatches: inverseOf(patches), count: { added: 0, updated: ids.length, removed: 0 },
    changedIds: [icon.id, ...ids] };
}
