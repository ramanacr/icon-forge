import { describe, expect, it } from 'vitest';
import type { IconV1, ProjectV1, SceneNodeV1 } from '@iconforge/project-model';
import { evaluateIconRules, GRID_ALIGNMENT_RULE } from '@iconforge/rules';
import { ProjectDispatcher } from './dispatcher.js';

const projectId = '0198e09b-a810-7000-8000-000000000001';
const iconId = '0198e09b-a810-7000-8000-000000000010';
const nodeId = '0198e09b-a810-7000-8000-0000000000e9';
const base = { commandVersion: '1.0' as const, projectId, issuedAt: '2026-10-02T00:00:00Z', actor: { kind: 'user' as const } };
let counter = 0;
const next = (): string => `0198e09b-a810-7000-8000-${(0x100 + ++counter).toString(16).padStart(12, '0')}`;
const stroke = { paint: { kind: 'token' as const, token: 'currentColor' }, width: 1.75, cap: 'round' as const, join: 'round' as const, miterLimit: 4 };

function open(...nodes: SceneNodeV1[]): ProjectDispatcher {
  const dispatcher = new ProjectDispatcher();
  dispatcher.dispatch({ ...base, commandId: next(), type: 'project.create', payload: { id: projectId, name: 'Set' } });
  const icon: IconV1 = { id: iconId, name: 'sample', aliases: [], tags: [], viewBox: [0, 0, 24, 24], nodes, variants: [],
    accessibility: { kind: 'decorative' }, provenanceIds: [] };
  dispatcher.dispatch({ ...base, commandId: next(), type: 'icon.add', expectedRevision: dispatcher.revision, payload: { icon } });
  return dispatcher;
}

const grid = (project: ProjectV1) => evaluateIconRules(project, project.icons[0]!).filter(({ diagnostic }) => diagnostic.code === GRID_ALIGNMENT_RULE);

/** Apply the grid fix the way the editor does, then undo it; returns the project after the fix. */
function applyAndUndo(dispatcher: ProjectDispatcher): ProjectV1 {
  const before = structuredClone(dispatcher.project!);
  const [result] = grid(before);
  expect(result?.fix, result?.fixReason).not.toBeNull();
  const revision = dispatcher.revision;
  dispatcher.dispatch({ ...base, commandId: next(), type: 'rule.applyFix', expectedRevision: revision,
    payload: { diagnostic: { ...result!.diagnostic, fix: { ...base, commandId: next(), expectedRevision: revision, ...result!.fix! } } } });
  const after = structuredClone(dispatcher.project!);
  expect(after.revision).toBe(revision + 1);
  expect(grid(after)).toEqual([]);
  dispatcher.dispatch({ ...base, commandId: next(), type: 'history.undo', payload: {} });
  expect(dispatcher.project!.icons).toEqual(before.icons);
  return after;
}

describe('rule.grid-alignment fix', () => {
  it('snaps path anchors and carries Bezier handles with them, as one undoable command', () => {
    const path: SceneNodeV1 = { id: nodeId, type: 'path', visible: true, locked: false, fillRule: 'nonzero', stroke,
      path: [{ start: [2.3, 2], closed: false, segments: [
        { k: 'C', c1: [4.3, 2], c2: [6, 4.2], to: [8, 5.8] },
        { k: 'Q', c: [9, 8], to: [10.2, 9] },
        { k: 'L', to: [12, 12] },
      ] }] };
    const dispatcher = open(path);
    expect(grid(dispatcher.project!)[0]!.diagnostic.message).toBe('3 points are off the 0.5-unit grid, first at (2.3, 2)');
    const after = applyAndUndo(dispatcher);
    const fixed = after.icons[0]!.nodes[0] as Extract<SceneNodeV1, { type: 'path' }>;
    expect(fixed.path[0]!.start).toEqual([2.5, 2]);
    expect(fixed.path[0]!.segments).toEqual([
      // c1 moves with the start anchor (+0.2), c2 with the end anchor (+0, +0.2); the end anchor snaps (8, 5.8) to (8, 6).
      { k: 'C', c1: [4.5, 2], c2: [6, 4.4], to: [8, 6] },
      // The quadratic control moves by the mean of its anchors' shifts.
      { k: 'Q', c: [8.9, 8.1], to: [10, 9] },
      { k: 'L', to: [12, 12] },
    ]);
  });

  it('snaps rect, circle, line and polyline geometry through setGeometry', () => {
    const rect: SceneNodeV1 = { id: nodeId, type: 'rect', visible: true, locked: false, x: 2.2, y: 3, width: 7, height: 6.4,
      rx: 1, ry: 1, fill: { kind: 'token', token: 'currentColor' } };
    expect((applyAndUndo(open(rect)).icons[0]!.nodes[0]) ).toMatchObject({ x: 2, y: 3, width: 7, height: 6.5, rx: 1 });
    const circle: SceneNodeV1 = { id: nodeId, type: 'ellipse', visible: true, locked: false, cx: 12.3, cy: 12, rx: 3.7, ry: 3.7,
      fill: { kind: 'token', token: 'currentColor' } };
    // A circle stays a circle (left and top edges plus the diameter snap), and an ellipse snaps its edges independently.
    expect(applyAndUndo(open(circle)).icons[0]!.nodes[0]).toMatchObject({ cx: 12.25, cy: 12.25, rx: 3.75, ry: 3.75 });
    const oval: SceneNodeV1 = { id: nodeId, type: 'ellipse', visible: true, locked: false, cx: 12.3, cy: 12, rx: 5.7, ry: 3.7,
      fill: { kind: 'token', token: 'currentColor' } };
    expect(applyAndUndo(open(oval)).icons[0]!.nodes[0]).toMatchObject({ cx: 12.25, cy: 12, rx: 5.75, ry: 3.5 });
    const line: SceneNodeV1 = { id: nodeId, type: 'line', visible: true, locked: false, x1: 2.1, y1: 2, x2: 18.4, y2: 2.9, stroke };
    expect(applyAndUndo(open(line)).icons[0]!.nodes[0]).toMatchObject({ x1: 2, y1: 2, x2: 18.5, y2: 3 });
    const polyline: SceneNodeV1 = { id: nodeId, type: 'polyline', visible: true, locked: false, closed: false,
      points: [2.1, 2, 6.6, 6.2, 10, 10], stroke };
    expect(applyAndUndo(open(polyline)).icons[0]!.nodes[0]).toMatchObject({ points: [2, 2, 6.5, 6, 10, 10] });
  });

  it('rejects malformed polyline geometry', () => {
    const polyline: SceneNodeV1 = { id: nodeId, type: 'polyline', visible: true, locked: false, closed: false,
      points: [2, 2, 6, 6], stroke };
    const dispatcher = open(polyline);
    const attempt = (points: number[]) => () => dispatcher.dispatch({ ...base, commandId: next(), type: 'node.update',
      expectedRevision: dispatcher.revision, payload: { iconId, nodeId, ops: [{ op: 'setGeometry', geometry: { type: 'polyline', points } }] } });
    expect(attempt([1, 1, 2])).toThrow('node.update.geometry.invalid');
    expect(attempt([1, 1])).toThrow('node.update.geometry.invalid');
    expect(attempt([1, 1, 2, Number.NaN])).toThrow();
    expect(attempt([1, 1, 2, 2.0004])).toThrow('node.update.geometry.invalid');
    expect(attempt([1, 1, 2, 2])).not.toThrow();
  });

  it('snaps in world space under an axis-aligned node transform', () => {
    // world x = 2 * local + 0.3; local 1.2 -> world 2.7 (off grid) -> snaps to 2.5 -> local 1.1
    const line: SceneNodeV1 = { id: nodeId, type: 'line', visible: true, locked: false, transform: [2, 0, 0, 2, 0.3, 0],
      x1: 1.2, y1: 1, x2: 5.2, y2: 1, stroke };
    const after = applyAndUndo(open(line));
    expect(after.icons[0]!.nodes[0]).toMatchObject({ x1: 1.1, x2: 5.1 });
  });

  it('respects locks with a visible reason, and skips shapes it cannot snap safely', () => {
    const locked: SceneNodeV1 = { id: nodeId, type: 'line', visible: true, locked: true, x1: 2.1, y1: 2, x2: 8, y2: 2, stroke };
    const [lockedResult] = grid(open(locked).project!);
    expect(lockedResult).toMatchObject({ fix: null, fixReason: 'The layer is locked; unlock it to snap its points.' });
    const group: SceneNodeV1 = { id: next(), type: 'group', visible: true, locked: true,
      children: [{ ...locked, locked: false }] };
    expect(grid(open(group).project!)[0]).toMatchObject({ fix: null, fixReason: expect.stringContaining('locked') });
    const sliver: SceneNodeV1 = { id: nodeId, type: 'rect', visible: true, locked: false, x: 2.1, y: 2, width: 0.1, height: 4,
      rx: 0, ry: 0, fill: { kind: 'token', token: 'currentColor' } };
    expect(grid(open(sliver).project!)[0]).toMatchObject({ fix: null, fixReason: expect.stringContaining('collapse') });
    const round: SceneNodeV1 = { id: nodeId, type: 'rect', visible: true, locked: false, x: 2.4, y: 2, width: 2.2, height: 4,
      rx: 1.1, ry: 1.1, fill: { kind: 'token', token: 'currentColor' } };
    expect(grid(open(round).project!)[0]).toMatchObject({ fix: null, fixReason: expect.stringContaining('corner radius') });
  });

  it('gives every unfixable finding a one-line reason and every fixable one none', () => {
    const path: SceneNodeV1 = { id: nodeId, type: 'path', visible: true, locked: false, fillRule: 'nonzero',
      fill: { kind: 'token', token: 'currentColor' }, path: [{ start: [2, 2], closed: false, segments: [{ k: 'L', to: [8.3, 8] }] }] };
    const project = open({ ...path, name: 'Bad Name' }).project!;
    const results = evaluateIconRules({ ...project, icons: [{ ...project.icons[0]!, name: 'Bad Name' }] }, { ...project.icons[0]!, name: 'Bad Name' });
    expect(results.length).toBeGreaterThan(1);
    for (const result of results) {
      if (result.fix === null) expect(result.fixReason, result.diagnostic.code).toMatch(/\S/);
      else expect(result.fixReason).toBeUndefined();
    }
    // Open-path-fill has no mechanical fix, so it says so.
    expect(results.find(({ diagnostic }) => diagnostic.code === 'rule.open-path-fill')?.fixReason).toBe('No automatic fix for this one; make the change by hand.');
  });
});
