import type { StarterEntry } from './starter-library.data.js';

export type { StarterEntry };
export type StarterIconName = string;

/** The starter library is a lazy chunk (~100 KB raw) so it never weighs on the initial shell. */
let loading: Promise<readonly StarterEntry[]> | undefined;
export function loadStarterLibrary(): Promise<readonly StarterEntry[]> {
  loading ??= import('./starter-library.data.js').then(module => module.STARTER_LIBRARY);
  return loading;
}

export function starterCategories(entries: readonly StarterEntry[]): string[] {
  return [...new Set(entries.map(entry => entry.category))].sort();
}

/** Case-insensitive search over name, label and tags; every query word must match. Optional category filter. */
export function filterStarters(entries: readonly StarterEntry[], query: string, category = ''): StarterEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter(entry => (!category || entry.category === category)
    && words.every(word => `${entry.name} ${entry.label} ${entry.tags}`.toLowerCase().includes(word)));
}

export function starterSvg(entry: StarterEntry, gridSize = 24): string {
  const body = gridSize === 24 ? entry.body : entry.body.replace(/\d+(?:\.\d+)?/g, value =>
    String(Math.round(Number(value) * gridSize / 24 * 1000) / 1000));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${gridSize} ${gridSize}" fill="none" stroke="#17233d" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}
