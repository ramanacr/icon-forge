import { describe, expect, it, vi } from 'vitest';
import { beginnerCapabilities } from './capabilities.js';
import { matchShortcut, paletteCommands, runPaletteCommand, searchCommands, SHORTCUTS, type PaletteHost } from './palette-registry.js';

/** `edit` is editing permitted; `busy` is a command in flight (controls disabled, but a new command may still wait its turn). */
function host(state: Partial<{ project: boolean; icon: boolean; edit: boolean; busy: boolean; selected: boolean; expert: boolean; draw: boolean }> = {}): PaletteHost {
  const on = { project: true, icon: true, edit: true, busy: false, selected: true, expert: false, ...state };
  const calls = vi.fn();
  return new Proxy({
    hasProject: () => on.project, hasIcon: () => on.icon, canEdit: () => on.edit && !on.busy, canQueueEdit: () => on.edit, drawable: () => state.draw ?? on.edit, selected: () => on.selected,
    canGroup: () => false, canUngroup: () => false, expert: () => on.expert, showGrid: () => true, showOverview: () => false,
    caps: () => beginnerCapabilities(null, 0, false), booleanReason: () => 'Select two shapes.', outlineReason: () => null,
    icons: () => [{ id: 'a', name: 'arrow' }, { id: 'b', name: 'home' }], activeIconId: () => 'a',
  }, { get: (target, name: string) => (target as Record<string, unknown>)[name] ?? ((...args: unknown[]) => calls(name, ...args)) }) as unknown as PaletteHost;
}

describe('command palette registry', () => {
  it('has unique ids and unique shortcuts', () => {
    const ids = paletteCommands(host()).map(command => command.id);
    expect(new Set(ids).size).toBe(ids.length);
    const labels = SHORTCUTS.map(item => `${item.shortcut.code}${item.shortcut.mod}${item.shortcut.shift}${item.shortcut.alt}`);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('explains why a command is unavailable from host state and the capability matrix', () => {
    const find = (h: PaletteHost, id: string) => paletteCommands(h).find(command => command.id === id)!;
    expect(find(host({ project: false }), 'icon.add').unavailable).toMatch(/project/);
    expect(find(host({ edit: false }), 'shape.rectangle').unavailable).toMatch(/read-only/);
    // A command in flight is not a reason: the new command is queued behind it (App.run), so shortcuts and the palette stay usable.
    expect(find(host({ busy: true }), 'shape.rectangle').unavailable).toBeNull();
    expect(find(host({ busy: true }), 'history.undo').unavailable).toBeNull();
    expect(find(host(), 'shape.path').unavailable).toMatch(/Expert/);
    expect(find(host({ expert: true }), 'shape.path').unavailable).toBeNull();
    expect(find(host(), 'layout.left').unavailable).toMatch(/two or more/);
    expect(find(host({ expert: true }), 'boolean.union').unavailable).toBe('Select two shapes.');
    expect(find(host(), 'icon.go.a').unavailable).toMatch(/already open/);
    expect(find(host(), 'icon.go.b').unavailable).toBeNull();
  });

  it('keeps the Draw commands on a phone, where every other edit is unavailable', () => {
    const commands = paletteCommands(host({ edit: false, draw: true }));
    const reason = (id: string) => commands.find(command => command.id === id)!.unavailable;
    expect(reason('icon.draw')).toBeNull();
    expect(reason('icon.drawNew')).toBeNull();
    expect(reason('icon.add')).not.toBeNull();
    expect(reason('history.undo')).not.toBeNull();
  });

  it('runs an available command through the host and refuses an unavailable one', () => {
    const h = host();
    expect(runPaletteCommand(h, 'shape.ellipse')).toBeNull();
    expect(runPaletteCommand(h, 'shape.path')).toMatch(/Expert/);
    expect(runPaletteCommand(h, 'nope')).toBe('Unknown command.');
  });

  it('searches by title words, keywords and group with ranking', () => {
    const commands = paletteCommands(host({ expert: true }));
    expect(searchCommands(commands, '')).toBe(commands);
    expect(searchCommands(commands, 'undo')[0]!.id).toBe('history.undo');
    expect(searchCommands(commands, 'bezier')[0]!.id).toBe('shape.path');
    expect(searchCommands(commands, 'add ell').map(command => command.id)).toEqual(['shape.ellipse', 'shape.outlinedEllipse']);
    expect(searchCommands(commands, 'home')[0]!.id).toBe('icon.go.b');
    expect(searchCommands(commands, 'zzzz')).toEqual([]);
  });

  it('matches shortcuts by physical key and modifiers', () => {
    const event = (code: string, extra: Partial<KeyboardEvent> = {}) =>
      ({ code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...extra });
    expect(matchShortcut(event('KeyZ', { ctrlKey: true }))).toBe('history.undo');
    expect(matchShortcut(event('KeyZ', { metaKey: true, shiftKey: true }))).toBe('history.redo');
    expect(matchShortcut(event('KeyE', { altKey: true, shiftKey: true }))).toBe('mode.expert');
    expect(matchShortcut(event('KeyZ'))).toBeUndefined();
    expect(matchShortcut(event('KeyZ', { ctrlKey: true, altKey: true }))).toBeUndefined();
  });
});
