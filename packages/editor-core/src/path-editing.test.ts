import { describe, expect, it } from 'vitest';
import { ProjectDispatcher } from '@iconforge/application';
import { applyPathEdits } from '@iconforge/commands';
import { canonicalJson, type IconV1, type PathDataV1 } from '@iconforge/project-model';
import { convertSegmentEdits, deleteNodeEdits, insertNodeEdits, movePointEdits, pathAnchors, PathEditGesture,
  setClosedEdits, setPointEdits } from './path-editing.js';

const id = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const base = { commandVersion: '1.0' as const, projectId: id(1), issuedAt: '2026-11-30T00:00:00Z', actor: { kind: 'user' as const } };
const path: PathDataV1 = [{ start: [4, 4], closed: false, segments: [
  { k: 'L', to: [20, 4] }, { k: 'C', c1: [20, 10], c2: [14, 20], to: [4, 20] }, { k: 'Q', c: [0, 12], to: [4, 6] }] }];
const icon: IconV1 = { id: id(4), name: 'curve', aliases: [], tags: [], viewBox: [0, 0, 24, 24], variants: [],
  accessibility: { kind: 'decorative' }, provenanceIds: [],
  nodes: [{ id: id(5), type: 'path', visible: true, locked: false, fillRule: 'nonzero', path }] };
function dispatcher(): ProjectDispatcher {
  const result = new ProjectDispatcher();
  result.dispatch({ ...base, commandId: id(2), type: 'project.create', payload: { id: id(1), name: 'Paths' } });
  result.dispatch({ ...base, commandId: id(3), type: 'icon.add', payload: { icon } });
  return result;
}

describe('path node editing builders', () => {
  it('lists anchors with their own handles', () => {
    expect(pathAnchors(path)).toEqual([
      { subpath: 0, anchor: 0, at: [4, 4] },
      { subpath: 0, anchor: 1, at: [20, 4], out: [20, 10] },
      { subpath: 0, anchor: 2, at: [4, 20], in: [14, 20], out: [0, 12] },
      { subpath: 0, anchor: 3, at: [4, 6], in: [0, 12] },
    ]);
  });

  it('moves an anchor with its cubic handles and a single handle alone', () => {
    const moved = applyPathEdits(path, movePointEdits(path, { subpath: 0, anchor: 1, part: 'anchor' }, 1, 0.5));
    expect(moved[0]!.segments.slice(0, 2)).toEqual([{ k: 'L', to: [21, 4.5] },
      { k: 'C', c1: [21, 10.5], c2: [14, 20], to: [4, 20] }]);
    const handle = applyPathEdits(path, setPointEdits(path, { subpath: 0, anchor: 2, part: 'in' }, [10, 10]));
    expect(handle[0]!.segments[1]).toEqual({ k: 'C', c1: [20, 10], c2: [10, 10], to: [4, 20] });
    const quad = applyPathEdits(path, movePointEdits(path, { subpath: 0, anchor: 3, part: 'in' }, 1, 1));
    expect(quad[0]!.segments[2]).toEqual({ k: 'Q', c: [1, 13], to: [4, 6] });
    expect(() => movePointEdits(path, { subpath: 0, anchor: 0, part: 'in' }, 1, 1)).toThrow('path.point.not-found');
  });

  it('adds and deletes nodes, converts segments and opens or closes the path', () => {
    const split = applyPathEdits(path, insertNodeEdits(path, 0, 1));
    expect(split[0]!.segments).toHaveLength(4);
    expect(split[0]!.segments[1]).toEqual({ k: 'C', c1: [20, 7], c2: [18.5, 11], to: [15.75, 14.25] });
    expect(applyPathEdits(path, insertNodeEdits(path, 0, 0))[0]!.segments[0]).toEqual({ k: 'L', to: [12, 4] });
    const merged = applyPathEdits(path, deleteNodeEdits(path, 0, 2));
    expect(merged[0]!.segments).toEqual([{ k: 'L', to: [20, 4] }, { k: 'C', c1: [20, 10], c2: [0, 12], to: [4, 6] }]);
    expect(applyPathEdits(path, deleteNodeEdits(path, 0, 0))[0]!.start).toEqual([20, 4]);
    expect(applyPathEdits(path, deleteNodeEdits(path, 0, 3))[0]!.segments).toHaveLength(2);
    const twoNodes: PathDataV1 = [{ start: [0, 0], closed: false, segments: [{ k: 'L', to: [1, 1] }] }];
    expect(() => deleteNodeEdits(twoNodes, 0, 1)).toThrow('path.node.minimum');
    expect(applyPathEdits(path, convertSegmentEdits(path, 0, 0, 'C'))[0]!.segments[0])
      .toEqual({ k: 'C', c1: [9.333, 4], c2: [14.667, 4], to: [20, 4] });
    expect(applyPathEdits(path, convertSegmentEdits(path, 0, 2, 'C'))[0]!.segments[2])
      .toEqual({ k: 'C', c1: [1.333, 14.667], c2: [1.333, 10], to: [4, 6] });
    expect(applyPathEdits(path, convertSegmentEdits(path, 0, 1, 'L'))[0]!.segments[1]).toEqual({ k: 'L', to: [4, 20] });
    expect(convertSegmentEdits(path, 0, 0, 'L')).toEqual([]);
    expect(applyPathEdits(path, setClosedEdits(path, 0, true))[0]!.closed).toBe(true);
    expect(setClosedEdits(path, 0, false)).toEqual([]);
  });
});

describe('path edit gesture', () => {
  it('previews outside the journal and commits one undoable, replayable command', () => {
    const app = dispatcher();
    const initial = canonicalJson(app.project);
    const journal = app.journal.length;
    const gesture = new PathEditGesture(app, { ...base, commandId: id(7), iconId: icon.id, nodeId: id(5) });
    for (let step = 1; step <= 50; step++) {
      gesture.update(movePointEdits(gesture.basePath, { subpath: 0, anchor: 0, part: 'anchor' }, step / 10, 0));
    }
    expect(gesture.preview.path[0]!.start).toEqual([9, 4]);
    expect(app.journal).toHaveLength(journal);
    expect(canonicalJson(app.project)).toBe(initial);
    expect(gesture.commit()?.revision).toBe(3);
    expect(app.journal).toHaveLength(journal + 1);
    const node = app.project!.icons[0]!.nodes[0]!;
    expect(node.type === 'path' && node.path[0]!.start).toEqual([9, 4]);
    expect(ProjectDispatcher.replay(null, app.journal).project).toEqual(app.project);
    app.dispatch({ ...base, commandId: id(8), type: 'history.undo', payload: {} });
    expect(canonicalJson({ ...app.project, revision: 0 })).toBe(canonicalJson({ ...JSON.parse(initial), revision: 0 }));
    expect(() => gesture.commit()).toThrow('gesture.finished');
  });

  it('commits nothing for a cancelled or zero-delta gesture and refuses non-path targets', () => {
    const app = dispatcher();
    const gesture = new PathEditGesture(app, { ...base, commandId: id(7), iconId: icon.id, nodeId: id(5) });
    gesture.update(movePointEdits(gesture.basePath, { subpath: 0, anchor: 1, part: 'anchor' }, 0, 0));
    expect(gesture.commit()).toBeNull();
    const cancelled = new PathEditGesture(app, { ...base, commandId: id(9), iconId: icon.id, nodeId: id(5) });
    cancelled.update(movePointEdits(cancelled.basePath, { subpath: 0, anchor: 1, part: 'anchor' }, 2, 0));
    cancelled.cancel();
    expect(app.journal).toHaveLength(2);
    expect(() => new PathEditGesture(app, { ...base, commandId: id(9), iconId: icon.id, nodeId: id(99) })).toThrow('not-a-path');
  });
});
