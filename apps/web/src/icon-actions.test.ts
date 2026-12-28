import { describe, expect, it } from 'vitest';
import { ProjectDispatcher } from '@iconforge/application';
import type { CommandEnvelopeV1 } from '@iconforge/commands';
import type { IconV1 } from '@iconforge/project-model';
import { isEmptyIcon, neighbourAfterRemove, normalizeIconName, renameProblem } from './icon-actions.js';

const projectId = '0198e09b-a810-7000-8000-999999999999';
const uuid = (n: number): string => `0198e09b-a810-7000-8000-${String(n).padStart(12, '0')}`;
let sequence = 500;
const envelope = (edit: object, revision: number): CommandEnvelopeV1 => ({ commandVersion: '1.0', commandId: uuid(sequence++), projectId,
  issuedAt: '2026-12-28T00:00:00Z', actor: { kind: 'user' }, expectedRevision: revision, ...edit }) as CommandEnvelopeV1;
const icon = (n: number, name: string, extra: Partial<IconV1> = {}): IconV1 => ({ id: uuid(n), name, aliases: [], tags: [],
  viewBox: [0, 0, 24, 24], nodes: [], variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [], ...extra });
const set = (...icons: IconV1[]): ProjectDispatcher => {
  const dispatcher = new ProjectDispatcher();
  dispatcher.dispatch(envelope({ type: 'project.create', payload: { id: projectId, name: 'Set' } }, 0));
  for (const item of icons) dispatcher.dispatch(envelope({ type: 'icon.add', payload: { icon: item } }, dispatcher.revision));
  return dispatcher;
};
const run = (dispatcher: ProjectDispatcher, type: string, payload: object): void => {
  dispatcher.dispatch(envelope({ type, payload }, dispatcher.revision));
};
const names = (dispatcher: ProjectDispatcher): string[] => dispatcher.project!.icons.map(item => item.name);

describe('icon names', () => {
  it('are stored in lower-case kebab form', () => {
    expect(normalizeIconName('  Arrow  Left_2 ')).toBe('arrow-left-2');
  });

  it('are refused when not a slug or already taken by another icon', () => {
    const icons = [{ id: 'a', name: 'home' }, { id: 'b', name: 'bell' }];
    expect(renameProblem(icons, 'a', 'Home')).toBeNull();
    expect(renameProblem(icons, 'a', 'alarm bell')).toBeNull();
    expect(renameProblem(icons, 'a', 'Bell')).toBe('Another icon is already named bell');
    for (const bad of ['', '   ', 'é', 'a--b', '-a', 'a'.repeat(65)]) expect(renameProblem(icons, 'a', bad)).toMatch(/letters, numbers and hyphens/);
  });
});

describe('delete and rename commands', () => {
  it('pick the next icon, else the previous one, else none', () => {
    const icons = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    expect(neighbourAfterRemove(icons, 'a')).toBe('b');
    expect(neighbourAfterRemove(icons, 'c')).toBe('b');
    expect(neighbourAfterRemove([{ id: 'a' }], 'a')).toBeNull();
    expect(neighbourAfterRemove(icons, 'x')).toBeNull();
  });

  it('delete is one undo step that restores the icon in its place; redo removes it again', () => {
    const dispatcher = set(icon(1, 'home', { done: true }), icon(2, 'bell'), icon(3, 'user'));
    const before = dispatcher.project!.icons;
    run(dispatcher, 'icon.remove', { iconId: uuid(2) });
    expect(names(dispatcher)).toEqual(['home', 'user']);
    run(dispatcher, 'history.undo', {});
    expect(dispatcher.project!.icons).toEqual(before);
    run(dispatcher, 'history.redo', {});
    expect(names(dispatcher)).toEqual(['home', 'user']);
  });

  it('rename keeps the icon and its place, is undoable, and the model refuses a duplicate name', () => {
    const dispatcher = set(icon(1, 'home', { done: true }), icon(2, 'bell'));
    run(dispatcher, 'icon.rename', { iconId: uuid(1), name: 'house' });
    expect(dispatcher.project!.icons[0]).toEqual(icon(1, 'house', { done: true }));
    expect(() => run(dispatcher, 'icon.rename', { iconId: uuid(1), name: 'bell' })).toThrow('Duplicate icon name');
    run(dispatcher, 'history.undo', {});
    expect(names(dispatcher)).toEqual(['home', 'bell']);
  });

  it('counts an icon without shapes as empty', () => {
    expect(isEmptyIcon(icon(1, 'home'))).toBe(true);
    expect(isEmptyIcon({ nodes: [{}] })).toBe(false);
  });
});
