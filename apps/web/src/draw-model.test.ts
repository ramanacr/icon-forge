import { describe, expect, it } from 'vitest';
import { ProjectDispatcher } from '@iconforge/application';
import { defaultDesignSystem } from '@iconforge/commands';
import type { IconV1, SceneNodeV1 } from '@iconforge/project-model';
import type { SketchSample } from '@iconforge/sketch';
import { DEFAULT_PEN, PEN_IDLE_MS, StrokeInput, addEdit, clientToGrid, describeStroke, fitIconStroke, hitNodes, penStyle, previewPath, removeEdit,
  sketchOptions, styleDifferences, undoSnapEdits, type DrawEdit, type PointerInput } from './draw-model.js';

const uuid = (n: number): string => `0198e09b-a810-7000-8000-${n.toString(16).padStart(12, '0')}`;
const identity = (x: number, y: number) => ({ x, y });
const event = (pointerType: string, timeStamp: number, x: number, y: number, extra: Partial<PointerInput> = {}): PointerInput =>
  ({ pointerId: pointerType === 'pen' ? 2 : pointerType === 'touch' ? 3 : 1, pointerType, button: 0, timeStamp, clientX: x, clientY: y, ...extra });

describe('pointer sample collection', () => {
  it('maps client pixels into the viewBox, letterboxed and clamped', () => {
    const map = clientToGrid({ left: 100, top: 50, width: 480, height: 240 }, [0, 0, 24, 24]);
    expect(map(220, 50)).toEqual({ x: 0, y: 0 });
    expect(map(340, 170)).toEqual({ x: 12, y: 12 });
    expect(map(0, 9999)).toEqual({ x: 0, y: 24 });
  });

  it('takes every coalesced event, or the event itself when the browser reports none', () => {
    const input = new StrokeInput();
    expect(input.down(event('mouse', 0, 1, 1), identity)).toBe('start');
    const coalesced = [event('mouse', 1, 2, 1), event('mouse', 2, 3, 1), event('mouse', 3, 4, 1)];
    expect(input.move(event('mouse', 3, 4, 1, { getCoalescedEvents: () => coalesced }))).toBe(true);
    expect(input.move(event('mouse', 4, 5, 1, { getCoalescedEvents: () => [] }))).toBe(true);
    expect(input.move(event('mouse', 5, 6, 1))).toBe(true);
    const samples = input.up(event('mouse', 6, 6, 1))!;
    expect(samples.map(sample => sample.x)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(samples.every(sample => !('pressure' in sample))).toBe(true);
    expect(input.drawing).toBe(false);
  });

  it('draws with one pointer only, and only with the primary button', () => {
    const input = new StrokeInput();
    expect(input.down(event('mouse', 0, 1, 1, { button: 2 }), identity)).toBe('ignored');
    expect(input.down(event('touch', 10, 1, 1), identity)).toBe('start');
    expect(input.down(event('mouse', 11, 9, 9, { pointerId: 4 }), identity)).toBe('ignored');
    expect(input.move(event('touch', 12, 9, 9, { pointerId: 4 }))).toBe(false);
    expect(input.up(event('touch', 13, 9, 9, { pointerId: 4 }))).toBeNull();
    expect(input.cancel(4)).toBe(false);
    expect(input.cancel(3)).toBe(true);
    expect(input.up(event('touch', 14, 2, 2))).toBeNull();
  });

  it('drops the stroke when a second finger lands, and draws again only after every finger lifted', () => {
    const input = new StrokeInput();
    const finger = (id: number, t: number, x: number) => event('touch', t, x, x, { pointerId: id, isPrimary: id === 10 });
    expect(input.down(finger(10, 0, 1), identity)).toBe('start');
    input.move(finger(10, 1, 2));
    expect(input.down(finger(11, 2, 9), identity)).toBe('cancel');
    expect(input.drawing).toBe(false);
    expect(input.up(finger(10, 3, 3))).toBeNull();
    // One finger is still down: a third does not draw.
    expect(input.down(finger(12, 4, 5), identity)).toBe('ignored');
    expect(input.up(finger(11, 5, 9))).toBeNull();
    input.cancel(12);
    expect(input.down(finger(13, 6, 4), identity)).toBe('start');
    expect(input.up(finger(13, 7, 5))).toHaveLength(2);
    // A lost `pointerup` does not block drawing for good: the next primary touch starts clean.
    input.down(finger(14, 8, 1), identity);
    input.cancel();
    expect(input.down(finger(10, 9, 1), identity)).toBe('start');
  });

  it('leaves a pen stroke alone when two fingers touch', () => {
    const input = new StrokeInput();
    input.down(event('pen', 0, 1, 1), identity);
    expect(input.down(event('touch', 1, 5, 5, { pointerId: 10 }), identity)).toBe('ignored');
    expect(input.down(event('touch', 2, 6, 6, { pointerId: 11 }), identity)).toBe('ignored');
    expect(input.up(event('pen', 3, 2, 2))).toHaveLength(2);
  });

  it('rejects the palm: no touch while the pen is down or was just seen', () => {
    const input = new StrokeInput();
    input.down(event('pen', 1000, 1, 1), identity);
    expect(input.down(event('touch', 1001, 20, 20), identity)).toBe('ignored');
    expect(input.move(event('touch', 1002, 21, 21))).toBe(false);
    expect(input.up(event('pen', 1003, 2, 2))).toHaveLength(2);
    expect(input.down(event('touch', 1003 + PEN_IDLE_MS - 1, 20, 20), identity)).toBe('ignored');
    expect(input.down(event('touch', 1003 + PEN_IDLE_MS, 20, 20), identity)).toBe('start');
    input.cancel();
    // A hovering pen counts as seen.
    input.move(event('pen', 9000, 1, 1));
    expect(input.down(event('touch', 9100, 20, 20), identity)).toBe('ignored');
  });

  it('lets the pen take over from a palm that landed first', () => {
    const input = new StrokeInput();
    expect(input.down(event('touch', 0, 20, 20), identity)).toBe('start');
    expect(input.down(event('pen', 50, 1, 1), identity)).toBe('start');
    expect(input.up(event('touch', 60, 22, 22))).toBeNull();
    expect(input.up(event('pen', 70, 2, 2))!.map(sample => sample.x)).toEqual([1, 2]);
  });

  it('previews the raw stroke as path data; a single point is a dot', () => {
    expect(previewPath([])).toBe('');
    expect(previewPath([{ x: 1, y: 2 }])).toBe('M1 2l0 0');
    expect(previewPath([{ x: 1.234, y: 2 }, { x: 3, y: 4 }])).toBe('M1.23 2L3 4');
  });
});

const projectId = uuid(1);
const iconId = uuid(2);
const base = (dispatcher: ProjectDispatcher, n: number) => ({ commandVersion: '1.0' as const, projectId, commandId: uuid(100 + n),
  expectedRevision: dispatcher.revision, issuedAt: '2026-12-27T00:00:00Z', actor: { kind: 'user' as const } });
let sequence = 0;
function send(dispatcher: ProjectDispatcher, edits: DrawEdit[]): void {
  const commands = edits.map((edit, index) => ({ ...base(dispatcher, ++sequence), ...edit, expectedRevision: dispatcher.revision + index }));
  if (commands.length === 1) dispatcher.dispatch(commands[0]!);
  else dispatcher.dispatchTransaction(commands);
}
function start(viewBox: IconV1['viewBox'] = [0, 0, 24, 24]): ProjectDispatcher {
  const dispatcher = new ProjectDispatcher();
  dispatcher.dispatch({ ...base(dispatcher, ++sequence), type: 'project.create', payload: { id: projectId, name: 'Draw', designSystem: defaultDesignSystem(24) } });
  dispatcher.dispatch({ ...base(dispatcher, ++sequence), type: 'icon.add', payload: { icon: { id: iconId, name: 'drawn', aliases: [], tags: [], viewBox,
    nodes: [], variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [] } } });
  return dispatcher;
}
const nodes = (dispatcher: ProjectDispatcher): SceneNodeV1[] => dispatcher.project!.icons[0]!.nodes;
const circle = (cx: number, cy: number, r: number): SketchSample[] => Array.from({ length: 73 }, (_, i) => {
  const a = i / 72 * 2 * Math.PI; const wobble = 1 + 0.01 * Math.sin(a * 7);
  return { x: cx + r * wobble * Math.cos(a), y: cy + r * wobble * Math.sin(a), t: i * 8 };
});
const line = (x1: number, y1: number, x2: number, y2: number): SketchSample[] =>
  Array.from({ length: 30 }, (_, i) => ({ x: x1 + (x2 - x1) * i / 29, y: y1 + (y2 - y1) * i / 29 + 0.05 * Math.sin(i), t: i * 8 }));
function draw(dispatcher: ProjectDispatcher, samples: SketchSample[], pen = DEFAULT_PEN) {
  const project = dispatcher.project!; const icon = project.icons[0]!;
  const fitted = fitIconStroke(project, icon, samples, pen)!;
  const node = { id: uuid(1000 + ++sequence), ...fitted.node } as SceneNodeV1;
  send(dispatcher, [addEdit(iconId, icon.nodes.length, node)]);
  return { fitted, node };
}

describe('the command path', () => {
  it('adds one node.add per stroke, in the set style, each its own undo step', () => {
    const dispatcher = start();
    const before = dispatcher.journal.length;
    const first = draw(dispatcher, circle(12, 12, 7));
    draw(dispatcher, line(4, 21, 20, 21));
    expect(dispatcher.journal.slice(before).map(entry => entry.command.type)).toEqual(['node.add', 'node.add']);
    expect(nodes(dispatcher).map(node => node.type)).toEqual(['ellipse', 'line']);
    expect(first.node).toMatchObject({ stroke: { width: 1.75, cap: 'round', join: 'round' } });
    dispatcher.dispatch({ ...base(dispatcher, ++sequence), type: 'history.undo', payload: {} });
    expect(nodes(dispatcher).map(node => node.type)).toEqual(['ellipse']);
  });

  it('undoes a snap in one step: the recognised node becomes the freehand path, and undo brings the shape back', () => {
    const dispatcher = start();
    draw(dispatcher, line(4, 21, 20, 21));
    const { fitted, node } = draw(dispatcher, circle(12, 12, 7));
    expect(fitted.result.recognized?.kind).toBe('circle');
    send(dispatcher, undoSnapEdits(iconId, 1, [node.id], [{ id: node.id, ...fitted.freehand } as SceneNodeV1]));
    expect(nodes(dispatcher).map(item => item.type)).toEqual(['line', 'path']);
    expect(nodes(dispatcher)[1]!.id).toBe(node.id);
    dispatcher.dispatch({ ...base(dispatcher, ++sequence), type: 'history.undo', payload: {} });
    expect(nodes(dispatcher).map(item => item.type)).toEqual(['line', 'ellipse']);
    dispatcher.dispatch({ ...base(dispatcher, ++sequence), type: 'history.redo', payload: {} });
    expect(nodes(dispatcher).map(item => item.type)).toEqual(['line', 'path']);
    expect(ProjectDispatcher.replay(null, dispatcher.journal).project).toEqual(dispatcher.project);
  });

  it('erases with one node.remove per gesture, hitting strokes, fills and transformed shapes but not locked layers', () => {
    const dispatcher = start();
    draw(dispatcher, circle(12, 12, 7));
    draw(dispatcher, line(2, 2, 22, 2));
    const project = () => dispatcher.project!;
    const [ring, top] = nodes(dispatcher);
    // Inside an outlined circle there is nothing to erase; on its line there is.
    expect(hitNodes(project(), nodes(dispatcher), { x: 12, y: 12 }, { x: 12, y: 12 }, 0.4)).toEqual([]);
    expect(hitNodes(project(), nodes(dispatcher), { x: 19, y: 12 }, { x: 19, y: 12 }, 0.4)).toEqual([ring!.id]);
    // A fast drag between two samples does not skip the strokes it crosses.
    expect(hitNodes(project(), nodes(dispatcher), { x: 12, y: 0 }, { x: 12, y: 24 }, 0.4)).toEqual([ring!.id, top!.id]);
    const filled = { ...ring!, fill: { kind: 'token', token: 'currentColor' }, locked: false } as SceneNodeV1;
    expect(hitNodes(project(), [filled], { x: 12, y: 12 }, { x: 12, y: 12 }, 0.4)).toEqual([ring!.id]);
    expect(hitNodes(project(), [{ ...filled, locked: true }], { x: 12, y: 12 }, { x: 12, y: 12 }, 0.4)).toEqual([]);
    const moved = { ...top!, transform: [1, 0, 0, 1, 0, 10] } as SceneNodeV1;
    expect(hitNodes(project(), [moved], { x: 12, y: 12 }, { x: 12, y: 12 }, 0.4)).toEqual([top!.id]);
    send(dispatcher, [removeEdit(iconId, [ring!.id, top!.id])]);
    expect(dispatcher.journal.at(-1)!.command.type).toBe('node.remove');
    expect(nodes(dispatcher)).toEqual([]);
    dispatcher.dispatch({ ...base(dispatcher, ++sequence), type: 'history.undo', payload: {} });
    expect(nodes(dispatcher)).toHaveLength(2);
  });

  it('works from the viewBox origin of an icon whose canvas does not start at zero', () => {
    const dispatcher = start([-12, -12, 24, 24]);
    const { node } = draw(dispatcher, circle(12, 12, 7));
    expect(node.transform).toEqual([1, 0, 0, 1, -12, -12]);
  });
});

describe('pen settings', () => {
  it('defaults to the set style and names what differs', () => {
    const designSystem = defaultDesignSystem(24);
    expect(penStyle(designSystem, [0, 0, 24, 24], DEFAULT_PEN).stroke).toEqual(designSystem.stroke);
    expect(styleDifferences(designSystem, DEFAULT_PEN)).toEqual([]);
    const pen = { ...DEFAULT_PEN, width: 3, cap: 'butt' as const };
    expect(penStyle(designSystem, [0, 0, 24, 24], pen).stroke).toMatchObject({ width: 3, cap: 'butt', join: 'round' });
    expect(styleDifferences(designSystem, pen)).toEqual(['stroke width 3 (set: 1.75)', 'butt caps (set: round)']);
  });

  it('turns the assists on and off', () => {
    const designSystem = defaultDesignSystem(24);
    const off = sketchOptions(designSystem, [0, 0, 24, 24], [], { ...DEFAULT_PEN, straighten: false, shapes: false, snapGrid: false, snapStrokes: false, snapGuides: false });
    expect(off).toMatchObject({ straighten: { enabled: false }, shapes: { enabled: false }, snap: { grid: { enabled: false }, endpoints: { enabled: false }, guides: { enabled: false } } });
    expect(off.shapes!.kinds).not.toContain('line');
    const dispatcher = start();
    const { fitted } = draw(dispatcher, circle(12, 12, 7), { ...DEFAULT_PEN, shapes: false });
    expect(fitted.result.recognized).toBeNull();
    expect(describeStroke(fitted.result)).toBe('Freehand stroke added.');
  });
});
