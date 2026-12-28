import { describe, expect, it } from 'vitest';
import { ProjectDispatcher } from '@iconforge/application';
import { defaultDesignSystem } from '@iconforge/commands';
import { PaperGeometryEngine } from '@iconforge/geometry-paper';
import { assertProject, canonicalJson, type SceneNodeV1 } from '@iconforge/project-model';
import { validateIconRules } from '@iconforge/rules';
import { sketchStyleFromDesignSystem, symmetryNodes, type SketchNode } from '@iconforge/sketch';
import { curvatureNode } from '@iconforge/sketch/tools';
import type { DrawEdit } from './draw-model.js';
import { changeRegions, findRegions, insidePath, type Region, type RegionShape } from './draw-regions.js';
import { CurvatureDraft, brushEdits, closedShapes, regionEdits, strokeEdits, widthChoices } from './draw-smooth-model.js';

const uuid = (n: number): string => `0198e09b-a810-7000-8000-${n.toString(16).padStart(12, '0')}`;
const projectId = uuid(1);
const iconId = uuid(2);
let sequence = 100;
const base = (dispatcher: ProjectDispatcher) => ({ commandVersion: '1.0' as const, projectId, commandId: uuid(++sequence),
  expectedRevision: dispatcher.revision, issuedAt: '2026-12-28T00:00:00Z', actor: { kind: 'user' as const } });
function send(dispatcher: ProjectDispatcher, edits: DrawEdit[]): void {
  const commands = edits.map((edit, index) => ({ ...base(dispatcher), ...edit, expectedRevision: dispatcher.revision + index }));
  if (commands.length === 1) dispatcher.dispatch(commands[0]!);
  else dispatcher.dispatchTransaction(commands);
}
function start(nodes: SceneNodeV1[], designSystem = defaultDesignSystem(24)): ProjectDispatcher {
  const dispatcher = new ProjectDispatcher();
  dispatcher.dispatch({ ...base(dispatcher), type: 'project.create', payload: { id: projectId, name: 'Draw', designSystem } });
  dispatcher.dispatch({ ...base(dispatcher), type: 'icon.add', payload: { icon: { id: iconId, name: 'drawn', aliases: [], tags: [],
    viewBox: [0, 0, 24, 24], nodes, variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [] } } });
  return dispatcher;
}
const nodesOf = (dispatcher: ProjectDispatcher): SceneNodeV1[] => dispatcher.project!.icons[0]!.nodes;
const undo = (dispatcher: ProjectDispatcher): void => { dispatcher.dispatch({ ...base(dispatcher), type: 'history.undo', payload: {} }); };

const stroke = { paint: { kind: 'token' as const, token: 'currentColor' }, width: 1.75, cap: 'round' as const, join: 'round' as const, miterLimit: 4 };
const rect = (id: number, x: number, y: number, size: number): SceneNodeV1 => ({ id: uuid(id), type: 'rect', visible: true, locked: false,
  x, y, width: size, height: size, rx: 0, ry: 0, fill: { kind: 'none' }, stroke });
const engine = new PaperGeometryEngine();
const points = (region: Region): string => region.path.map(sub => [sub.start, ...sub.segments.map(segment => segment.to)].map(p => p.join(',')).sort().join(' ')).join(';');

describe('curvature pen taps', () => {
  const tap = (draft: CurvatureDraft, x: number, y: number, at: number, extra: { held?: number; alt?: boolean; moved?: boolean } = {}) =>
    draft.tap({ point: { x, y }, downAt: at, upAt: at + (extra.held ?? 60), alt: extra.alt ?? false, moved: extra.moved ?? false }, 0.6);

  it('places points; Alt or a long press makes a corner, and on an existing point toggles it', () => {
    const draft = new CurvatureDraft();
    expect(tap(draft, 4, 4, 0)).toBe('point');
    expect(tap(draft, 10, 4, 1000, { held: 700 })).toBe('corner');
    expect(tap(draft, 16, 8, 3000, { alt: true })).toBe('corner');
    expect(tap(draft, 10.2, 4, 4000, { alt: true })).toBe('toggled');
    expect(draft.points).toEqual([{ x: 4, y: 4 }, { x: 10, y: 4, corner: false }, { x: 16, y: 8, corner: true }]);
    // A slow drag that moved is a placed point, not a long press.
    expect(tap(draft, 12, 16, 5000, { held: 900, moved: true })).toBe('point');
  });

  it('finishes on a double tap and closes on the first point', () => {
    const draft = new CurvatureDraft();
    tap(draft, 4, 4, 0); tap(draft, 10, 4, 1000);
    expect(tap(draft, 10, 4.1, 1200)).toBe('finish');
    expect(draft.points).toHaveLength(2);
    expect(tap(draft, 4, 4, 3000)).toBe('point');
    expect(tap(draft, 4.2, 4, 5000)).toBe('close');
    draft.removeLast();
    expect(draft.points).toHaveLength(2);
  });
});

describe('smooth brush edits', () => {
  const zigzag: SceneNodeV1 = { id: uuid(10), type: 'polyline', visible: true, locked: false, closed: false, fill: { kind: 'none' }, stroke,
    points: Array.from({ length: 17 }, (_, i) => [4 + i, i % 2 ? 11 : 12]).flat() };
  const brush = [{ x: 8, y: 11.5 }, { x: 16, y: 11.5 }];

  it('replaces a touched polyline with a relaxed path in one undo step, keeping id, place and style', () => {
    const dispatcher = start([rect(11, 1, 1, 3), zigzag, rect(12, 20, 20, 3)]);
    const before = canonicalJson(dispatcher.project);
    const edits = brushEdits(iconId, nodesOf(dispatcher), brush, 2);
    expect(edits.map(edit => edit.type)).toEqual(['node.remove', 'node.add']);
    expect(edits).toEqual(brushEdits(iconId, nodesOf(dispatcher), brush, 2));
    send(dispatcher, edits);
    expect(nodesOf(dispatcher).map(node => node.id)).toEqual([uuid(11), uuid(10), uuid(12)]);
    expect(nodesOf(dispatcher)[1]).toMatchObject({ type: 'path', stroke });
    undo(dispatcher);
    expect(canonicalJson({ ...dispatcher.project, revision: 0, updatedAt: '' })).toBe(canonicalJson({ ...JSON.parse(before), revision: 0, updatedAt: '' }));
  });

  it('works in a transformed layer and leaves locked, hidden and primitive layers alone', () => {
    const moved: SceneNodeV1 = { ...zigzag, transform: [1, 0, 0, 1, 0, 6] };
    expect(brushEdits(iconId, [moved], brush, 2)).toEqual([]);
    expect(brushEdits(iconId, [moved], brush.map(p => ({ x: p.x, y: p.y + 6 })), 2)).toHaveLength(2);
    expect(brushEdits(iconId, [{ ...zigzag, locked: true }, rect(11, 8, 8, 8)], brush, 2)).toEqual([]);
    expect(brushEdits(iconId, [{ ...zigzag, visible: false }], brush, 2)).toEqual([]);
  });
});

describe('shape builder regions', () => {
  const shapes = closedShapes([rect(20, 4, 4, 10), rect(21, 10, 10, 10)]);

  it('takes closed, visible, unlocked shapes only', () => {
    const open: SceneNodeV1 = { id: uuid(30), type: 'line', visible: true, locked: false, x1: 0, y1: 0, x2: 5, y2: 5, stroke };
    expect(closedShapes([open, { ...rect(31, 0, 0, 4), locked: true }, rect(32, 0, 0, 4)]).map(shape => shape.id)).toEqual([uuid(32)]);
  });

  it('splits two overlapping squares into three regions (golden)', () => {
    const regions = findRegions(shapes, engine);
    expect(regions.map(region => [region.members, points(region)])).toEqual([
      [[0, 1], '10,10 10,14 14,10 14,14'],
      [[0], '10,10 10,14 14,10 14,4 4,14 4,4'],
      [[1], '10,14 10,20 14,10 14,14 20,10 20,20'],
    ]);
    expect(insidePath({ x: 12, y: 12 }, regions[0]!.path)).toBe(true);
    expect(insidePath({ x: 6, y: 6 }, regions[0]!.path)).toBe(false);
  });

  it('gives each disconnected piece its own region and keeps a hole with its outer contour', () => {
    const bar: RegionShape = { id: 'bar', fillRule: 'nonzero', path: closedShapes([{ ...rect(22, 0, 8, 1), width: 24, height: 2 } as SceneNodeV1])[0]!.path };
    const pieces = findRegions([closedShapes([rect(23, 8, 4, 8)])[0]!, bar], engine);
    expect(pieces.filter(region => region.members.join() === '1')).toHaveLength(2);
    expect(pieces.filter(region => region.members.join() === '0')).toHaveLength(2);
    const ring = findRegions(closedShapes([rect(24, 4, 4, 16), rect(25, 8, 8, 8)]), engine);
    const outer = ring.find(region => region.members.join() === '0')!;
    expect(outer.path).toHaveLength(2);
    expect(insidePath({ x: 12, y: 12 }, outer.path)).toBe(false);
    expect(() => findRegions(Array.from({ length: 7 }, (_, i) => ({ ...shapes[0]!, id: String(i) })), engine)).toThrow('draw.too-many-shapes');
  });

  it('merges the touched regions, keeping what is left of the other shape', () => {
    const regions = findRegions(shapes, engine);
    const all = changeRegions(shapes, regions, [0, 1, 2], 'merge', engine)!;
    expect(all.affected).toEqual([uuid(20), uuid(21)]);
    expect(all.merged).toHaveLength(1);
    expect(all.merged![0]!.segments).toHaveLength(7);
    expect(all.remainders).toEqual([]);
    // Drag over the first square only: it stays whole and the second keeps its own part.
    const first = changeRegions(shapes, regions, [0, 1], 'merge', engine)!;
    expect(first.merged).toEqual(shapes[0]!.path);
    expect(first.remainders.map(item => item.id)).toEqual([uuid(21)]);
    // A tap on one region of a single shape changes nothing.
    expect(changeRegions([shapes[0]!], findRegions([shapes[0]!], engine), [0], 'merge', engine)).toBeNull();
  });

  it('removes the touched regions', () => {
    const regions = findRegions(shapes, engine);
    const lens = changeRegions(shapes, regions, [0], 'remove', engine)!;
    expect(lens.merged).toBeNull();
    expect(lens.remainders.map(item => [item.id, item.path[0]!.segments.length])).toEqual([[uuid(20), 5], [uuid(21), 5]]);
  });

  it('turns a change into one transaction that keeps the backmost style, and undoes in one step', () => {
    const dispatcher = start([rect(40, 0, 0, 2), rect(20, 4, 4, 10), rect(41, 22, 22, 1), rect(21, 10, 10, 10)]);
    const regions = findRegions(shapes, engine);
    send(dispatcher, regionEdits(iconId, nodesOf(dispatcher), changeRegions(shapes, regions, [0, 1, 2], 'merge', engine)!, () => uuid(50)));
    expect(nodesOf(dispatcher).map(node => node.id)).toEqual([uuid(40), uuid(50), uuid(41)]);
    expect(nodesOf(dispatcher)[1]).toMatchObject({ type: 'path', stroke, fill: { kind: 'none' } });
    undo(dispatcher);
    expect(nodesOf(dispatcher).map(node => node.id)).toEqual([uuid(40), uuid(20), uuid(41), uuid(21)]);
    send(dispatcher, regionEdits(iconId, nodesOf(dispatcher), changeRegions(shapes, regions, [1], 'remove', engine)!, () => uuid(51)));
    expect(nodesOf(dispatcher).map(node => node.id)).toEqual([uuid(40), uuid(20), uuid(41), uuid(21)]);
    expect(nodesOf(dispatcher)[1]!.type).toBe('path');
  });
});

describe('stroke edits', () => {
  const design = defaultDesignSystem(24);

  it('offers widths around the set width', () => {
    expect(widthChoices(design)).toEqual([0.875, 1.312, 1.75, 2.188, 2.625, 3.5]);
  });

  it('changes only selected stroked layers that differ, and matches the set style again', () => {
    const filled: SceneNodeV1 = { id: uuid(61), type: 'ellipse', visible: true, locked: false, cx: 12, cy: 12, rx: 2, ry: 2, fill: stroke.paint };
    const dispatcher = start([rect(60, 4, 4, 6), filled]);
    const ids = new Set([uuid(60), uuid(61)]);
    expect(strokeEdits(iconId, nodesOf(dispatcher), ids, { cap: 'round' }, design)).toEqual([]);
    send(dispatcher, strokeEdits(iconId, nodesOf(dispatcher), ids, { width: 3.5 }, design));
    send(dispatcher, strokeEdits(iconId, nodesOf(dispatcher), ids, { cap: 'square' }, design));
    expect(nodesOf(dispatcher)[0]).toMatchObject({ stroke: { width: 3.5, cap: 'square' } });
    send(dispatcher, strokeEdits(iconId, nodesOf(dispatcher), ids, 'set', design));
    expect(nodesOf(dispatcher)[0]).toMatchObject({ stroke: { width: 1.75, cap: 'round' } });
    expect(ProjectDispatcher.replay(null, dispatcher.journal).project).toEqual(dispatcher.project);
  });
});

// Phase 10 exit criterion: what the tools draw passes validation in outline and in filled sets, and replays.
describe('D4 output in outline and filled sets', () => {
  for (const style of ['outline', 'filled'] as const) {
    it(`has no validation error or warning (${style})`, () => {
      const designSystem = { ...defaultDesignSystem(24), style };
      const options = { style: sketchStyleFromDesignSystem(designSystem) };
      const curve = curvatureNode([{ x: 4, y: 12 }, { x: 8, y: 6 }, { x: 10, y: 12 }], false, options)!;
      const loop = curvatureNode([{ x: 4, y: 14 }, { x: 8, y: 18 }, { x: 4, y: 20 }], true, options)!;
      const drawn = [curve, loop].flatMap(node => symmetryNodes(node, 'vertical', { x: 12, y: 12 }))
        .map((node: SketchNode, i) => ({ id: uuid(200 + i), ...node }) as SceneNodeV1);
      const dispatcher = start([], designSystem);
      expect(dispatcher.project!.designSystem.style).toBe(style);
      send(dispatcher, drawn.map((node, i): DrawEdit => ({ type: 'node.add', payload: { iconId, index: i, node } })));
      send(dispatcher, brushEdits(iconId, nodesOf(dispatcher), [{ x: 8, y: 6 }, { x: 9, y: 9 }], 2));
      const shapes = closedShapes(nodesOf(dispatcher));
      const regions = findRegions(shapes, engine);
      send(dispatcher, regionEdits(iconId, nodesOf(dispatcher), changeRegions(shapes, regions, regions.map((_, i) => i), 'merge', engine)!, () => uuid(300)));
      const project = dispatcher.project!;
      expect(() => assertProject(project)).not.toThrow();
      expect(validateIconRules(project, project.icons[0]!).filter(item => item.severity !== 'info')).toEqual([]);
      expect(ProjectDispatcher.replay(null, dispatcher.journal).project).toEqual(project);
    });
  }
});
