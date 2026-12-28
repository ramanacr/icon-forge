/**
 * Delete and rename of a single icon (ADR-037, "Phone export and single-icon edits"): pure rules shared by the workspace commands and the
 * icon menu. No DOM. The commands are the existing `icon.remove` and `icon.rename`, so both are journalled and undoable.
 */

interface Named { id: string; name: string }

/** An icon name as it is stored: lower case, with spaces and underscores turned into hyphens. */
export const normalizeIconName = (requested: string): string => requested.trim().toLowerCase().replace(/[\s_]+/g, '-');

/** Why `requested` cannot become the name of `iconId`, or null when it can. */
export function renameProblem(icons: readonly Named[], iconId: string, requested: string): string | null {
  const name = normalizeIconName(requested);
  if (name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) return 'Icon name must use letters, numbers and hyphens';
  return icons.some(icon => icon.id !== iconId && icon.name === name) ? `Another icon is already named ${name}` : null;
}

/** The icon to show after `iconId` is removed: the one that takes its place, else the one before it, else none. */
export function neighbourAfterRemove(icons: readonly { id: string }[], iconId: string): string | null {
  const index = icons.findIndex(icon => icon.id === iconId);
  if (index < 0) return null;
  return (icons[index + 1] ?? icons[index - 1])?.id ?? null;
}

/** An icon with no shapes: exports leave it out unless asked (variants only change or hide existing shapes, so they add none). */
export const isEmptyIcon = (icon: { nodes: readonly unknown[] }): boolean => icon.nodes.length === 0;
