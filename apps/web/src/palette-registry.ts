import type { BeginnerCapabilities } from './capabilities.js';

/**
 * Command palette registry (UX Command palette). Every entry runs a method of the editor host, which dispatches through
 * the same workspace and command layer as the buttons; the palette itself never touches the document. Availability
 * comes from the host state and the capability matrix, so a command that cannot apply says why instead of acting
 * approximately. This module is data plus pure functions and loads lazily (never in the shell chunk).
 */
type Flag = () => boolean;
type Value<T> = () => T;
export type DockTabName = 'SVG' | 'Paths' | 'Components' | 'Variants' | 'Font' | 'Preview' | 'Validation' | 'Recipe';

/** The slice of the editor host the registry reads and calls. The App component satisfies it structurally. */
export interface PaletteHost {
  readonly hasProject: Flag; readonly hasIcon: Flag; readonly canEdit: Flag; readonly canQueueEdit: Flag; readonly drawable: Flag; readonly selected: Flag;
  readonly canGroup: Flag; readonly canUngroup: Flag; readonly expert: Flag;
  readonly showGrid: Flag; readonly showOverview: Flag;
  readonly caps: Value<BeginnerCapabilities>;
  readonly booleanReason: Value<string | null>; readonly outlineReason: Value<string | null>;
  readonly icons: Value<{ id: string; name: string }[]>; readonly activeIconId: Value<string | null>;
  runSaveProject(): void; runSaveProjectAs(): void; openExportWizard(): void; toggleOverview(): void; runAddIcon(): void; openTraceImage(origin?: Event): void;
  openDraw(): void; runDrawNewIcon(): void;
  runUndo(): void; runRedo(): void; runGroup(): void; runUngroup(): void; runDeleteSelection(): void;
  runAddRectangle(outline?: boolean): void; runAddRoundedRectangle(): void; runAddEllipse(outline?: boolean): void;
  runAddLine(): void; runAddPolygon(): void; runAddPolyline(): void; runAddPath(): void;
  runLayout(kind: string): void; runFlip(axis: 'horizontal' | 'vertical'): void;
  runBoolean(op: 'union' | 'subtract' | 'intersect' | 'exclude'): void; runOutline(): void;
  toggleExpert(): void; toggleGrid(): void; toggleSizePreview(): void; runMakeConsistent(): void;
  chooseIcon(id: string): void; showDockTab(tab: DockTabName): void;
}

export interface Shortcut { code: string; mod?: boolean; shift?: boolean; alt?: boolean; label: string }
export interface PaletteCommand {
  id: string; title: string; group: string; keywords: string; shortcut?: Shortcut;
  /** Reason the command cannot run now, or null. */
  unavailable: string | null; run: () => void;
}

const isMac = (): boolean => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export function shortcutLabel(shortcut: Shortcut, mac = isMac()): string {
  const key = shortcut.code.startsWith('Key') ? shortcut.code.slice(3) : shortcut.code === 'Delete' ? 'Delete' : shortcut.code;
  return [shortcut.mod ? (mac ? 'Cmd' : 'Ctrl') : '', shortcut.alt ? (mac ? 'Option' : 'Alt') : '', shortcut.shift ? 'Shift' : '', key]
    .filter(Boolean).join('+');
}
const key = (code: string, options: Omit<Shortcut, 'code' | 'label'> = {}): Shortcut => ({ code, ...options, label: shortcutLabel({ code, ...options, label: '' }) });

interface Entry {
  id: string; title: string; group: string; keywords?: string; shortcut?: Shortcut;
  /** Returns the reason this command cannot run, or null. */
  check: (host: PaletteHost) => string | null;
  run: (host: PaletteHost) => void;
}

const needProject = (host: PaletteHost): string | null => host.hasProject() ? null : 'Create or open a project first.';
const needIcon = (host: PaletteHost): string | null => needProject(host) ?? (host.hasIcon() ? null : 'Add or choose an icon first.');
const needEdit = (host: PaletteHost): string | null => needIcon(host)
  ?? (host.canQueueEdit() ? null : 'Editing is unavailable (read-only or recovering).'); // a command in flight is no reason: the new one waits its turn
// Drawing stays available on phones, where other edits are not (ADR-037).
const needDrawable = (host: PaletteHost): string | null => host.drawable() ? null : 'Editing is unavailable (read-only or recovering).';
const needSelection = (host: PaletteHost): string | null => needEdit(host) ?? (host.selected() ? null : 'Select a layer first.');
const needExpert = (host: PaletteHost): string | null => host.expert() ? null : 'Switch on Expert mode first.';
const needExpertEdit = (host: PaletteHost): string | null => needExpert(host) ?? needEdit(host);
const fromControl = (state: { enabled: boolean; reason: string }): string | null => state.enabled ? null : state.reason;
const dock = (tab: DockTabName): Pick<Entry, 'check' | 'run'> =>
  ({ check: host => needExpert(host) ?? needIcon(host), run: host => host.showDockTab(tab) });

const LAYOUTS: [string, string][] = [['left', 'Align left'], ['center-x', 'Align horizontal centers'], ['right', 'Align right'],
  ['top', 'Align top'], ['center-y', 'Align vertical centers'], ['bottom', 'Align bottom'],
  ['distribute-x', 'Distribute horizontally'], ['distribute-y', 'Distribute vertically']];
const BOOLEANS: ['union' | 'subtract' | 'intersect' | 'exclude', string][] = [['union', 'Union'], ['subtract', 'Subtract'],
  ['intersect', 'Intersect'], ['exclude', 'Exclude']];

const ENTRIES: Entry[] = [
  { id: 'project.save', title: 'Save project', group: 'Project', keywords: 'write file download', shortcut: key('KeyS', { mod: true }),
    check: needEdit, run: host => host.runSaveProject() },
  { id: 'project.save-as', title: 'Save as…', group: 'Project', keywords: 'write file new copy picker', check: needEdit, run: host => host.runSaveProjectAs() },
  { id: 'project.export', title: 'Export icons…', group: 'Project', keywords: 'svg sprite png ico font download compile', check: needProject, run: host => host.openExportWizard() },
  { id: 'project.overview', title: 'Toggle set overview', group: 'Project', keywords: 'grid all icons', check: needProject, run: host => host.toggleOverview() },
  { id: 'project.consistent', title: 'Make consistent…', group: 'Project', keywords: 'batch style normalize stroke radius paint', check: needEdit, run: host => host.runMakeConsistent() },
  { id: 'icon.add', title: 'Add icon', group: 'Project', keywords: 'new blank', check: needEdit, run: host => host.runAddIcon() },
  { id: 'icon.draw', title: 'Draw icon', group: 'Project', keywords: 'sketch freehand pen pencil', check: host => needIcon(host) ?? needDrawable(host), run: host => host.openDraw() },
  { id: 'icon.drawNew', title: 'Draw a new icon', group: 'Project', keywords: 'sketch freehand pen blank',
    check: host => needProject(host) ?? needDrawable(host), run: host => host.runDrawNewIcon() },
  // The tracer is left out of release builds until its legal review is recorded (types/build-flags.d.ts).
  ...(__ICONFORGE_TRACER__ ? [{ id: 'icon.trace', title: 'Trace image…', group: 'Project', keywords: 'bitmap png jpeg webp import vectorize convert raster logo', check: host => needProject(host) ?? (host.canEdit() ? null : 'Editing is unavailable (read-only, busy or recovering).'), run: host => host.openTraceImage() } satisfies Entry] : []),
  { id: 'history.undo', title: 'Undo', group: 'Edit', keywords: 'revert history', shortcut: key('KeyZ', { mod: true }), check: needEdit, run: host => host.runUndo() },
  { id: 'history.redo', title: 'Redo', group: 'Edit', keywords: 'history again', shortcut: key('KeyZ', { mod: true, shift: true }), check: needEdit, run: host => host.runRedo() },
  { id: 'node.group', title: 'Group selection', group: 'Edit', keywords: 'combine layers', shortcut: key('KeyG', { mod: true }),
    check: host => needEdit(host) ?? (host.canGroup() ? null : 'Select two or more top-level layers.'), run: host => host.runGroup() },
  { id: 'node.ungroup', title: 'Ungroup selection', group: 'Edit', keywords: 'split layers', shortcut: key('KeyG', { mod: true, shift: true }),
    check: host => needEdit(host) ?? (host.canUngroup() ? null : 'Select one plain group.'), run: host => host.runUngroup() },
  { id: 'node.remove', title: 'Delete selection', group: 'Edit', keywords: 'remove layer', check: needSelection, run: host => host.runDeleteSelection() },
  { id: 'shape.rectangle', title: 'Add rectangle', group: 'Add', keywords: 'shape square', check: needEdit, run: host => host.runAddRectangle() },
  { id: 'shape.roundedRectangle', title: 'Add rounded rectangle', group: 'Add', keywords: 'shape', check: needEdit, run: host => host.runAddRoundedRectangle() },
  { id: 'shape.ellipse', title: 'Add ellipse', group: 'Add', keywords: 'shape circle', check: needEdit, run: host => host.runAddEllipse() },
  { id: 'shape.outlinedRectangle', title: 'Add outlined rectangle', group: 'Add', keywords: 'shape stroke', check: needEdit, run: host => host.runAddRectangle(true) },
  { id: 'shape.outlinedEllipse', title: 'Add outlined ellipse', group: 'Add', keywords: 'shape circle stroke', check: needEdit, run: host => host.runAddEllipse(true) },
  { id: 'shape.line', title: 'Add line', group: 'Add', keywords: 'shape stroke', check: needEdit, run: host => host.runAddLine() },
  { id: 'shape.polygon', title: 'Add polygon', group: 'Add', keywords: 'shape closed', check: needEdit, run: host => host.runAddPolygon() },
  { id: 'shape.polyline', title: 'Add polyline', group: 'Add', keywords: 'shape open', check: needEdit, run: host => host.runAddPolyline() },
  { id: 'shape.path', title: 'Add path', group: 'Add', keywords: 'pen nodes bezier curve', check: needExpertEdit, run: host => host.runAddPath() },
  ...LAYOUTS.map<Entry>(([kind, title]) => ({ id: `layout.${kind}`, title, group: 'Arrange', keywords: 'align distribute position',
    check: host => needEdit(host) ?? fromControl(host.caps().align), run: host => host.runLayout(kind) })),
  { id: 'transform.flipH', title: 'Flip horizontal', group: 'Arrange', keywords: 'mirror', check: host => needSelection(host) ?? fromControl(host.caps().size), run: host => host.runFlip('horizontal') },
  { id: 'transform.flipV', title: 'Flip vertical', group: 'Arrange', keywords: 'mirror', check: host => needSelection(host) ?? fromControl(host.caps().size), run: host => host.runFlip('vertical') },
  ...BOOLEANS.map<Entry>(([op, title]) => ({ id: `boolean.${op}`, title: `Boolean ${title.toLowerCase()}`, group: 'Expert', keywords: 'combine shapes path',
    check: host => needExpertEdit(host) ?? host.booleanReason(), run: host => host.runBoolean(op) })),
  { id: 'node.outlineStroke', title: 'Outline stroke', group: 'Expert', keywords: 'expand stroke to fill', check: host => needExpertEdit(host) ?? host.outlineReason(), run: host => host.runOutline() },
  { id: 'mode.expert', title: 'Toggle Expert mode', group: 'View', keywords: 'beginner advanced switch', shortcut: key('KeyE', { alt: true, shift: true }),
    check: needProject, run: host => host.toggleExpert() },
  { id: 'view.grid', title: 'Toggle grid', group: 'View', keywords: 'guides safe area', check: needIcon, run: host => host.toggleGrid() },
  { id: 'view.sizes', title: 'Toggle size preview', group: 'View', keywords: 'themes light dark', check: needIcon, run: host => host.toggleSizePreview() },
  { id: 'dock.validation', title: 'Open Validation dock', group: 'Expert', keywords: 'rules diagnostics problems fix', shortcut: key('KeyV', { alt: true, shift: true }), ...dock('Validation') },
  { id: 'dock.svg', title: 'Open SVG source editor', group: 'Expert', keywords: 'code text markup', ...dock('SVG') },
  { id: 'dock.paths', title: 'Open Paths dock', group: 'Expert', keywords: 'nodes segments handles', ...dock('Paths') },
  { id: 'dock.components', title: 'Open Components dock', group: 'Expert', keywords: 'symbols instances parameters bindings', ...dock('Components') },
  { id: 'dock.variants', title: 'Open Variants dock', group: 'Expert', keywords: 'style size state overrides', ...dock('Variants') },
];

export const SHORTCUTS: { id: string; shortcut: Shortcut }[] = ENTRIES.filter(entry => entry.shortcut)
  .map(entry => ({ id: entry.id, shortcut: entry.shortcut! }));

/** Every registered command with its current availability. Per-icon navigation entries follow the static ones. */
export function paletteCommands(host: PaletteHost): PaletteCommand[] {
  const commands: PaletteCommand[] = ENTRIES.map(entry => ({ id: entry.id, title: entry.title, group: entry.group,
    keywords: entry.keywords ?? '', ...(entry.shortcut ? { shortcut: entry.shortcut } : {}), unavailable: entry.check(host), run: () => entry.run(host) }));
  if (host.hasProject()) {
    for (const icon of host.icons().slice(0, 500)) {
      commands.push({ id: `icon.go.${icon.id}`, title: `Go to icon ${icon.name}`, group: 'Icons', keywords: 'open switch select',
        unavailable: icon.id === host.activeIconId() ? 'This icon is already open.' : null, run: () => host.chooseIcon(icon.id) });
    }
  }
  return commands;
}

/** Shortcut lookup (physical key codes, so Option on macOS and non-Latin layouts behave). Undefined when nothing matches. */
export function matchShortcut(event: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>): string | undefined {
  const mod = event.ctrlKey || event.metaKey;
  return SHORTCUTS.find(({ shortcut }) => shortcut.code === event.code && Boolean(shortcut.mod) === mod
    && Boolean(shortcut.shift) === event.shiftKey && Boolean(shortcut.alt) === event.altKey)?.id;
}

/** Run one registered command if it is available. Returns the unavailable reason, or null when it ran. */
export function runPaletteCommand(host: PaletteHost, id: string): string | null {
  const command = paletteCommands(host).find(candidate => candidate.id === id);
  if (!command) return 'Unknown command.';
  if (command.unavailable) return command.unavailable;
  command.run();
  return null;
}

/**
 * Search: every query word must prefix a word of the title or keywords, or appear inside the title. Better matches
 * sort first (title word prefix, then title substring, then keyword prefix); ties keep registry order.
 */
export function searchCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return commands;
  const scored: { command: PaletteCommand; score: number; order: number }[] = [];
  commands.forEach((command, order) => {
    const title = command.title.toLowerCase();
    const titleWords = title.split(/[^a-z0-9]+/);
    const keywordWords = command.keywords.toLowerCase().split(/\s+/);
    let score = 0;
    for (const word of words) {
      if (titleWords.some(candidate => candidate.startsWith(word))) score += 3;
      else if (title.includes(word)) score += 2;
      else if (keywordWords.some(candidate => candidate.startsWith(word)) || command.group.toLowerCase().startsWith(word)) score += 1;
      else return;
    }
    scored.push({ command, score, order });
  });
  return scored.sort((left, right) => right.score - left.score || left.order - right.order).map(item => item.command);
}
