import { describe, expect, it } from 'vitest';
import { ProjectDispatcher } from '@iconforge/application';
import type { CommandEnvelopeV1 } from '@iconforge/commands';
import { decodeProjectArchive, encodeProjectArchive } from '@iconforge/persistence';
import type { IconV1, ProjectV1 } from '@iconforge/project-model';
import { doneEdit, type DrawEdit } from './draw-model.js';
import { STARTER_KITS, TILE_GAP, TILE_WIDTH, kitPlan, revealTile, stepIcon, stripWindow } from './draw-tiles-model.js';

const projectId = '0198e09b-a810-7000-8000-999999999999';
const uuid = (n: number): string => `0198e09b-a810-7000-8000-${String(n).padStart(12, '0')}`;
let sequence = 100;
const envelope = (edit: DrawEdit | { type: 'project.create'; payload: { id: string; name: string } }, revision: number): CommandEnvelopeV1 =>
  ({ commandVersion: '1.0', commandId: uuid(sequence++), projectId, issuedAt: '2026-12-28T00:00:00Z', actor: { kind: 'user' },
    expectedRevision: revision, ...edit } as CommandEnvelopeV1);
const blank = (id: string, name: string, extra: Partial<IconV1> = {}): IconV1 => ({ id, name, aliases: [], tags: [], viewBox: [0, 0, 24, 24],
  nodes: [], variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [], ...extra });
const ids = (): (() => string) => { let n = 0; return () => uuid(++n); };

function setWith(...icons: IconV1[]): ProjectDispatcher {
  const dispatcher = new ProjectDispatcher();
  dispatcher.dispatch(envelope({ type: 'project.create', payload: { id: projectId, name: 'Set' } }, 0));
  for (const icon of icons) dispatcher.dispatch(envelope({ type: 'icon.add', payload: { icon } }, dispatcher.revision));
  return dispatcher;
}
const apply = (dispatcher: ProjectDispatcher, edits: DrawEdit[]): void => {
  dispatcher.dispatchTransaction(edits.map((edit, index) => envelope(edit, dispatcher.revision + index)));
};
const names = (project: ProjectV1 | null): string[] => project!.icons.map(icon => icon.name);
const history = (type: 'history.undo' | 'history.redo', dispatcher: ProjectDispatcher): void => {
  dispatcher.dispatch({ ...envelope(doneEdit(uuid(1), true), dispatcher.revision), type, payload: {} } as CommandEnvelopeV1);
};
const appBasics = STARTER_KITS[0]!;

describe('starter kits', () => {
  it('offers App basics, Commerce and Media as unique kebab-case names', () => {
    expect(STARTER_KITS.map(kit => kit.name)).toEqual(['App basics', 'Commerce', 'Media']);
    expect(appBasics.names).toEqual(['home', 'search', 'settings', 'user', 'bell', 'plus', 'close', 'menu', 'check', 'trash', 'edit', 'share']);
    for (const kit of STARTER_KITS) {
      expect(new Set(kit.names).size).toBe(kit.names.length);
      for (const name of kit.names) expect(name).toMatch(/^[a-z]+(-[a-z]+)*$/);
    }
  });

  it('adds named empty icons on the set grid as one undo step, the same every time', () => {
    const dispatcher = setWith(blank(uuid(900), 'logo'));
    const plan = kitPlan(dispatcher.project!, appBasics, ids());
    expect(plan).toEqual(kitPlan(dispatcher.project!, appBasics, ids()));
    expect(plan).toMatchObject({ added: 12, skipped: 0, replaced: null, first: uuid(1) });
    apply(dispatcher, plan.edits);
    expect(names(dispatcher.project)).toEqual(['logo', ...appBasics.names]);
    expect(dispatcher.project!.icons[1]).toEqual(blank(uuid(1), 'home'));
    history('history.undo', dispatcher);
    expect(names(dispatcher.project)).toEqual(['logo']);
    history('history.redo', dispatcher);
    expect(names(dispatcher.project)).toEqual(['logo', ...appBasics.names]);
  });

  it('leaves names that are in the set, or reserved by it, alone', () => {
    const dispatcher = setWith(blank(uuid(900), 'home'), blank(uuid(901), 'bell'));
    const project = structuredClone(dispatcher.project!);
    project.designSystem.naming.reserved = ['menu'];
    const plan = kitPlan(project, appBasics, ids());
    expect(plan).toMatchObject({ added: 9, skipped: 3, replaced: null });
    apply(dispatcher, kitPlan(dispatcher.project!, appBasics, ids()).edits);
    expect(kitPlan(dispatcher.project!, appBasics, ids())).toEqual({ edits: [], first: null, added: 0, skipped: 12, replaced: null });
  });

  it('takes the place of the untouched icon that Draw new icon made, and of nothing else', () => {
    const dispatcher = setWith(blank(uuid(900), 'icon-1'));
    const plan = kitPlan(dispatcher.project!, appBasics, ids());
    expect(plan.replaced).toBe('icon-1');
    apply(dispatcher, plan.edits);
    expect(names(dispatcher.project)).toEqual(appBasics.names);
    history('history.undo', dispatcher);
    expect(names(dispatcher.project)).toEqual(['icon-1']);

    const kept: Partial<IconV1>[] = [{ done: true }, { tags: ['mine'] }, { accessibility: { kind: 'informative', label: 'Mine' } },
      { nodes: [{ id: uuid(902), type: 'line', visible: true, locked: false, x1: 1, y1: 1, x2: 2, y2: 2,
        stroke: { paint: { kind: 'token', token: 'currentColor' }, width: 1.75, cap: 'round', join: 'round', miterLimit: 4 } }] }];
    for (const extra of kept) expect(kitPlan(setWith(blank(uuid(900), 'icon-1', extra)).project!, appBasics, ids()).replaced).toBeNull();
    expect(kitPlan(setWith(blank(uuid(900), 'icon-1'), blank(uuid(901), 'icon-2')).project!, appBasics, ids()).replaced).toBeNull();
    expect(kitPlan(setWith(blank(uuid(900), 'logo')).project!, appBasics, ids()).replaced).toBeNull();
  });
});

describe('done marks', () => {
  it('set and clear as single undo steps and survive a project archive round trip', async () => {
    const dispatcher = setWith(blank(uuid(1), 'home'), blank(uuid(2), 'bell'));
    apply(dispatcher, [doneEdit(uuid(2), true)]);
    expect(dispatcher.project!.icons.map(icon => icon.done)).toEqual([undefined, true]);
    const bytes = await encodeProjectArchive(dispatcher.project!);
    expect(bytes).toEqual(await encodeProjectArchive(dispatcher.project!));
    expect((await decodeProjectArchive(bytes)).project.icons[1]!.done).toBe(true);
    history('history.undo', dispatcher);
    expect(dispatcher.project!.icons[1]).not.toHaveProperty('done');
    history('history.redo', dispatcher);
    expect(dispatcher.project!.icons[1]!.done).toBe(true);
    apply(dispatcher, [doneEdit(uuid(2), false)]);
    expect(dispatcher.project!.icons[1]).not.toHaveProperty('done');
    // The journal replays to the same project, as after a reload.
    expect(ProjectDispatcher.replay(null, dispatcher.journal).project).toEqual(dispatcher.project);
    history('history.undo', dispatcher);
    expect(dispatcher.project!.icons[1]!.done).toBe(true);
  });
});

describe('previous, next and the tile strip', () => {
  it('steps through the set in its own order and wraps', () => {
    const icons = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(stepIcon(icons, 'a', 1)).toBe('b');
    expect(stepIcon(icons, 'a', -1)).toBe('c');
    expect(stepIcon(icons, 'c', 1)).toBe('a');
    expect(stepIcon([{ id: 'a' }], 'a', 1)).toBeNull();
    expect(stepIcon(icons, 'z', 1)).toBeNull();
  });

  it('keeps only the tiles near the scroll position, with space for the rest', () => {
    const pitch = TILE_WIDTH + TILE_GAP;
    expect(stripWindow(3, 0, 800)).toEqual({ start: 0, end: 3, padStart: 0, padEnd: 0 });
    const middle = stripWindow(1000, 500 * pitch, 800);
    expect(middle.start).toBe(496);
    expect(middle.end - middle.start).toBeLessThan(25);
    expect(middle.padStart + (middle.end - middle.start) * pitch + middle.padEnd).toBe(1000 * pitch);
    expect(stripWindow(1000, 1e9, 800).end).toBe(1000);
  });

  it('scrolls only as far as needed to show a tile whole', () => {
    const pitch = TILE_WIDTH + TILE_GAP;
    expect(revealTile(2, 0, 800)).toBe(0);
    expect(revealTile(20, 0, 800)).toBe(20 * pitch + TILE_WIDTH - 800);
    expect(revealTile(1, 500, 800)).toBe(pitch);
  });
});
