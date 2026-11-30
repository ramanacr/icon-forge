import { describe, expect, it } from 'vitest';
import type { IconV1, ProjectV1, SceneNodeV1 } from '@iconforge/project-model';
import { applyProjectCommand, type NodeUpdateOp, type ProjectCommand } from './project.js';
import { applyPathEdits } from './path-edit.js';
import { assertCommandEnvelope } from './validation.js';

const uid = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const envelope = { commandVersion: '1.0' as const, commandId: uid(2), projectId: uid(1),
  issuedAt: '2026-11-30T00:00:00Z', actor: { kind: 'user' as const } };
const stroke = { paint: { kind: 'token' as const, token: 'currentColor' }, width: 2, cap: 'round' as const,
  join: 'round' as const, miterLimit: 4 };
const nodes: SceneNodeV1[] = [
  { id: uid(10), type: 'rect', visible: true, locked: false, x: 2, y: 2, width: 10, height: 8, rx: 2, ry: 2 },
  { id: uid(11), type: 'ellipse', visible: true, locked: false, cx: 12, cy: 12, rx: 4, ry: 4 },
  { id: uid(12), type: 'line', visible: true, locked: false, x1: 2, y1: 2, x2: 20, y2: 2, stroke },
  { id: uid(13), type: 'path', visible: true, locked: false, fillRule: 'nonzero', stroke, path: [{ start: [4, 4],
    segments: [{ k: 'L', to: [20, 4] }, { k: 'C', c1: [20, 10], c2: [14, 20], to: [4, 20] }], closed: false }] },
  { id: uid(14), type: 'path', visible: true, locked: true, fillRule: 'nonzero', path: [{ start: [0, 0],
    segments: [{ k: 'L', to: [1, 1] }], closed: false }] },
];
const icon: IconV1 = { id: uid(4), name: 'expert', aliases: [], tags: [], viewBox: [0, 0, 24, 24], nodes,
  variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [] };

function project(): ProjectV1 {
  const created = applyProjectCommand(null, { ...envelope, type: 'project.create', payload: { id: uid(1), name: 'P' } });
  return applyProjectCommand(created.project, { ...envelope, type: 'icon.add', payload: { icon } }).project;
}
const update = (nodeId: string, ops: NodeUpdateOp[]): ProjectCommand =>
  ({ ...envelope, type: 'node.update', payload: { iconId: icon.id, nodeId, ops } });
const edit = (nodeId: string, edits: unknown[]): ProjectCommand =>
  ({ ...envelope, type: 'path.editSegments', payload: { iconId: icon.id, nodeId, edits } } as ProjectCommand);
const node = (state: ProjectV1, index: number) => state.icons[0]!.nodes[index]!;

describe('expert node.update operations', () => {
  it('sets exact geometry, transform, opacity and fill rule as one reversible patch', () => {
    const start = project();
    const command = update(uid(10), [{ op: 'setGeometry', geometry: { type: 'rect', x: 1.5, y: 3, width: 12, height: 6 } },
      { op: 'setTransform', transform: [1, 0, 0, 1, 0.25, -1] }, { op: 'setOpacity', opacity: 0.5 }]);
    expect(assertCommandEnvelope(command)).toBe(command);
    const result = applyProjectCommand(start, command);
    expect(node(result.project, 0)).toMatchObject({ x: 1.5, y: 3, width: 12, height: 6, rx: 2,
      transform: [1, 0, 0, 1, 0.25, -1], opacity: 0.5 });
    expect(result.patches).toHaveLength(1);
    expect(result.inversePatches[0]).toMatchObject({ after: start.icons[0]!.nodes[0] });
    const cleared = applyProjectCommand(result.project, update(uid(10), [{ op: 'setTransform', transform: null },
      { op: 'setOpacity', opacity: null }]));
    expect(node(cleared.project, 0)).not.toHaveProperty('transform');
    expect(node(cleared.project, 0)).not.toHaveProperty('opacity');
    expect(node(applyProjectCommand(start, update(uid(13), [{ op: 'setFillRule', fillRule: 'evenodd' }])).project, 3))
      .toMatchObject({ fillRule: 'evenodd' });
    expect(node(applyProjectCommand(start, update(uid(12), [{ op: 'setGeometry',
      geometry: { type: 'line', x1: 0, y1: 0, x2: 24, y2: 24 } }])).project, 2)).toMatchObject({ x2: 24, y2: 24 });
  });

  it('rejects mismatched, unquantized or constraint-breaking values', () => {
    const start = project();
    const cases: [string, NodeUpdateOp[], string][] = [
      [uid(10), [{ op: 'setGeometry', geometry: { type: 'ellipse', cx: 1, cy: 1, rx: 1, ry: 1 } }], 'type-mismatch'],
      [uid(13), [{ op: 'setGeometry', geometry: { type: 'rect', x: 0, y: 0, width: 1, height: 1 } }], 'geometry.unsupported'],
      [uid(11), [{ op: 'setGeometry', geometry: { type: 'ellipse', cx: 1, cy: 1, rx: 0, ry: 1 } }], 'geometry.invalid'],
      [uid(11), [{ op: 'setGeometry', geometry: { type: 'ellipse', cx: 1.00001, cy: 1, rx: 1, ry: 1 } }], 'geometry.invalid'],
      [uid(10), [{ op: 'setGeometry', geometry: { type: 'rect', x: 0, y: 0, width: 2, height: 2 } }], 'corner-radius.invalid'],
      [uid(10), [{ op: 'setTransform', transform: [1, 0, 0, 1, Number.NaN, 0] }], 'transform.invalid'],
      [uid(10), [{ op: 'setOpacity', opacity: 2 }], 'opacity.invalid'],
      [uid(10), [{ op: 'setFillRule', fillRule: 'evenodd' }], 'fill-rule.unsupported'],
    ];
    for (const [nodeId, ops, code] of cases) expect(() => applyProjectCommand(start, update(nodeId, ops))).toThrow(code);
    // Shrinking and re-rounding together is valid in one patch.
    expect(node(applyProjectCommand(start, update(uid(10), [{ op: 'setGeometry',
      geometry: { type: 'rect', x: 0, y: 0, width: 2, height: 2 } }, { op: 'setCornerRadius', radius: 1 }])).project, 0))
      .toMatchObject({ width: 2, rx: 1 });
  });
});

describe('path.editSegments', () => {
  it('moves, inserts, converts, deletes and closes as one reversible node patch', () => {
    const start = project();
    const command = edit(uid(13), [
      { op: 'setStart', at: [3, 3], subpath: 0 },
      { op: 'insertSegment', subpath: 0, index: 1, segment: { k: 'L', to: [20, 12] } },
      { op: 'replaceSegment', subpath: 0, segment: 0, with: { k: 'Q', c: [12, 0], to: [20, 4] } },
      { op: 'removeSegment', subpath: 0, segment: 2 },
      { op: 'setClosed', subpath: 0, closed: true },
    ]);
    expect(assertCommandEnvelope(command)).toBe(command);
    const result = applyProjectCommand(start, command);
    expect(node(result.project, 3)).toMatchObject({ path: [{ start: [3, 3], closed: true,
      segments: [{ k: 'Q', c: [12, 0], to: [20, 4] }, { k: 'L', to: [20, 12] }] }] });
    expect(result.patches).toEqual([{ op: 'replace', path: ['icons', '0', 'nodes', '3'],
      before: start.icons[0]!.nodes[3], after: result.project.icons[0]!.nodes[3] }]);
    expect(result.inversePatches[0]).toMatchObject({ before: result.project.icons[0]!.nodes[3], after: start.icons[0]!.nodes[3] });
  });

  it('rejects malformed edits, locked nodes and non-path targets without mutating input', () => {
    const start = project();
    const snapshot = JSON.stringify(start);
    const bad: [string, unknown[], string][] = [
      [uid(13), [], 'empty'],
      [uid(13), [{ op: 'setStart', subpath: 1, at: [0, 0] }], 'index.invalid'],
      [uid(13), [{ op: 'replaceSegment', subpath: 0, segment: 5, with: { k: 'L', to: [0, 0] } }], 'index.invalid'],
      [uid(13), [{ op: 'setStart', subpath: 0, at: [0.00001, 0] }], 'point.invalid'],
      [uid(13), [{ op: 'removeSegment', subpath: 0, segment: 0 }, { op: 'removeSegment', subpath: 0, segment: 0 }], 'last-segment'],
      [uid(14), [{ op: 'setClosed', subpath: 0, closed: true }], 'path.editSegments.locked'],
      [uid(10), [{ op: 'setClosed', subpath: 0, closed: true }], 'not-a-path'],
      [uid(99), [{ op: 'setClosed', subpath: 0, closed: true }], 'node.not-found'],
    ];
    for (const [nodeId, edits, code] of bad) expect(() => applyProjectCommand(start, edit(nodeId, edits))).toThrow(code);
    expect(JSON.stringify(start)).toBe(snapshot);
    for (const malformed of [{ op: 'setStart', subpath: 0 }, { op: 'teleport', subpath: 0 },
      { op: 'replaceSegment', subpath: 0, segment: 0, with: { k: 'A', to: [0, 0] } },
      { op: 'setClosed', subpath: 0, closed: 'yes' }]) {
      expect(() => assertCommandEnvelope(edit(uid(13), [malformed]))).toThrow('Invalid command');
    }
    const path = start.icons[0]!.nodes[3]!;
    if (path.type !== 'path') throw new Error('fixture');
    expect(applyPathEdits(path.path, [{ op: 'setClosed', subpath: 0, closed: true }])).not.toBe(path.path);
  });
});

describe('component instance arguments (node.update setArguments)', () => {
  const componentId = uid(60);
  const inner = { ...nodes[2]!, id: uid(61) } as SceneNodeV1;
  const component = { id: componentId, name: 'bar', parameters: [{ name: 'weight', type: 'number' as const, default: 2, min: 1, max: 4 }],
    bindings: [{ parameter: 'weight', nodeId: uid(61), field: 'stroke.width' as const }], nodes: [inner] };
  function withInstance(): ProjectV1 {
    const added = applyProjectCommand(project(), { ...envelope, type: 'component.add', payload: { component } }).project;
    return applyProjectCommand(added, { ...envelope, type: 'component.instantiate',
      payload: { iconId: icon.id, index: 5, nodeId: uid(62), componentId, arguments: {} } }).project;
  }

  it('replaces instance arguments as one reversible patch and rejects invalid ones', () => {
    const start = withInstance();
    const command = update(uid(62), [{ op: 'setArguments', arguments: { weight: 3 } }]);
    expect(assertCommandEnvelope(command)).toBe(command);
    const result = applyProjectCommand(start, command);
    expect(result.project.icons[0]!.nodes[5]).toMatchObject({ type: 'instance', arguments: { weight: 3 } });
    expect(result.patches).toHaveLength(1);
    expect(result.inversePatches[0]).toMatchObject({ after: start.icons[0]!.nodes[5] });
    expect(() => applyProjectCommand(start, update(uid(62), [{ op: 'setArguments', arguments: { weight: 9 } }]))).toThrow();
    expect(() => applyProjectCommand(start, update(uid(62), [{ op: 'setArguments', arguments: { missing: 1 } }]))).toThrow();
    expect(() => applyProjectCommand(start, update(uid(10), [{ op: 'setArguments', arguments: {} }])))
      .toThrow('node.update.arguments.unsupported');
  });
});
