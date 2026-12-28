// The set tiles of the Draw screen without Angular (ADR-037, D3): starter kits of named empty icons, previous and next, the windowed
// tile strip and the picture of one icon that the tiles and the preview share.
import { renderIconSvg } from '@iconforge/editor-core';
import type { IconV1, ProjectV1 } from '@iconforge/project-model';
import type { DrawEdit } from './draw-model.js';

// ------------------------------------------------------------------------------------------------------------- starter kits

export interface StarterKit { id: string; name: string; names: readonly string[] }

/** Names only, no artwork: each kit is a list of common interface concepts to draw, not a copy of any icon set. */
export const STARTER_KITS: readonly StarterKit[] = [
  { id: 'app-basics', name: 'App basics', names: ['home', 'search', 'settings', 'user', 'bell', 'plus', 'close', 'menu', 'check', 'trash', 'edit', 'share'] },
  { id: 'commerce', name: 'Commerce', names: ['cart', 'bag', 'tag', 'credit-card', 'receipt', 'gift', 'truck', 'package', 'store', 'percent', 'heart', 'star'] },
  { id: 'media', name: 'Media', names: ['play', 'pause', 'stop', 'skip-back', 'skip-forward', 'volume', 'volume-off', 'microphone', 'camera', 'image', 'video', 'music'] },
];

export interface KitPlan {
  /** One transaction: the whole kit is one undo step. Empty when the set has every name already. */
  edits: DrawEdit[];
  /** The icon to draw first: the first one added. */
  first: string | null;
  added: number;
  skipped: number;
  /** The blank `icon-N` that "Draw new icon" made and the kit takes the place of. */
  replaced: string | null;
}

/** A blank icon nobody has named or worked on, alone in its set: the one "Draw new icon" made to have somewhere to draw. */
function placeholder(project: ProjectV1): IconV1 | null {
  const [icon, ...others] = project.icons;
  if (!icon || others.length || !/^icon-\d+$/.test(icon.name) || icon.nodes.length || icon.variants.length || icon.done
    || icon.aliases.length || icon.tags.length || icon.category || icon.font || icon.motion || icon.recipeRef || icon.ruleOverrides
    || icon.provenanceIds.length || icon.accessibility.kind !== 'decorative' || icon.accessibility.label) return null;
  return icon;
}

/** The commands that add a kit's empty icons, in the kit's order. Names already in the set (or reserved by it) are left alone. */
export function kitPlan(project: ProjectV1, kit: StarterKit, newId: () => string): KitPlan {
  const taken = new Set([...project.icons.map(icon => icon.name), ...project.designSystem.naming.reserved]);
  const names = kit.names.filter(name => !taken.has(name));
  const { width, height } = project.designSystem.grid;
  const icons = names.map((name): IconV1 => ({ id: newId(), name, aliases: [], tags: [], viewBox: [0, 0, width, height], nodes: [],
    variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [] }));
  const blank = icons.length ? placeholder(project) : null;
  return {
    edits: [...(blank ? [{ type: 'icon.remove', payload: { iconId: blank.id } } as const] : []),
      ...icons.map(icon => ({ type: 'icon.add', payload: { icon } }) as const)],
    first: icons[0]?.id ?? null, added: icons.length, skipped: kit.names.length - icons.length, replaced: blank?.name ?? null,
  };
}

// --------------------------------------------------------------------------------------------------------------- navigation

/** The icon `step` places from `currentId` in set order, wrapping at both ends; null when there is nowhere else to go. */
export function stepIcon(icons: readonly { id: string }[], currentId: string | null, step: 1 | -1): string | null {
  const index = icons.findIndex(icon => icon.id === currentId);
  if (index < 0 || icons.length < 2) return null;
  return icons[(index + step + icons.length) % icons.length]!.id;
}

// ----------------------------------------------------------------------------------------------------------- the tile strip

/** Tile width and gap in CSS pixels; draw-screen.scss draws the same. */
export const TILE_WIDTH = 76;
export const TILE_GAP = 6;
const OVERSCAN = 4;

/** Which tiles of a horizontally scrolled strip need DOM (a set can hold a thousand icons), and the space the others take. */
export function stripWindow(count: number, scrollLeft: number, width: number): { start: number; end: number; padStart: number; padEnd: number } {
  const pitch = TILE_WIDTH + TILE_GAP;
  const visible = Math.ceil(Math.max(width, pitch) / pitch) + OVERSCAN * 2;
  const start = Math.min(Math.max(0, Math.floor(scrollLeft / pitch) - OVERSCAN), Math.max(0, count - visible));
  const end = Math.min(count, start + visible);
  return { start, end, padStart: start * pitch, padEnd: (count - end) * pitch };
}

/** The scroll position that shows tile `index` whole, moving as little as possible. */
export function revealTile(index: number, scrollLeft: number, width: number): number {
  const left = index * (TILE_WIDTH + TILE_GAP);
  if (left < scrollLeft) return left;
  return left + TILE_WIDTH > scrollLeft + width ? left + TILE_WIDTH - width : scrollLeft;
}

// ----------------------------------------------------------------------------------------------------------------- pictures

export type Surface = 'light' | 'dark';
/** The ink of `currentColor` on each sample surface (the same two the editor's size preview uses). */
export const INK: Record<Surface, string> = { light: '#17233d', dark: '#ffffff' };

/**
 * One icon as an `<img>` source: the renderer builds real SVG elements from the validated model, they are serialised and URL-encoded
 * into a `data:` image, which can run nothing. No markup sink, so the CSP and Trusted Types policy stay as they are. Only the one icon
 * is validated, so a large set costs no more per picture than a small one.
 */
export function iconImage(document: Document, project: ProjectV1, icon: IconV1, surface: Surface): string {
  const svg = renderIconSvg(document, { ...project, icons: [icon] }, icon, { theme: surface });
  svg.setAttribute('color', INK[surface]);
  return `data:image/svg+xml,${encodeURIComponent(new document.defaultView!.XMLSerializer().serializeToString(svg))}`;
}

/** Everything a picture of `icon` depends on: equal keys, equal pictures. */
export const imageKey = (project: ProjectV1, icon: IconV1): string => JSON.stringify([icon.viewBox, icon.nodes, project.tokens, project.components]);
