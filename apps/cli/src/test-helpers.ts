import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { vi } from 'vitest';
import type { IconV1, ProjectV1 } from '@iconforge/project-model';
import { encodeProjectArchive } from '@iconforge/persistence';
import { runCli } from './main.js';

export const id = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const stroke = (width: number) => ({ paint: { kind: 'token' as const, token: 'currentColor' }, width, cap: 'round' as const,
  join: 'round' as const, miterLimit: 4 });
const icon = (n: number, name: string, width: number): IconV1 => ({ id: id(n), name, aliases: [], tags: ['ui'], viewBox: [0, 0, 24, 24],
  variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [],
  nodes: [{ id: id(n + 100), type: 'rect', visible: true, locked: false, x: 4, y: 4, width: 16, height: 16, rx: 0, ry: 0,
    fill: { kind: 'none' }, stroke: stroke(width) }] });

/** Outline project with one conforming icon and one whose stroke width violates the set (a fixable warning). */
export const fixture = (): ProjectV1 => ({
  schemaVersion: '1.0', id: id(1), name: 'CLI fixture', revision: 1,
  designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 }, style: 'outline',
    stroke: { width: 2, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 2, defaultPaintToken: 'currentColor',
    naming: { pattern: 'kebab', reserved: [] }, severities: {} },
  tokens: [], components: [], provenance: [], icons: [icon(10, 'good', 2), icon(20, 'thin', 1)],
  exportProfiles: [{ id: id(4), name: 'web-svg', target: 'svg', options: { precision: 3, sizeAttrs: false, paintMode: 'currentColor', metadata: false } }],
});

export const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M4 4h16v16H4z" fill="none" stroke="#000" stroke-width="2"/></svg>';

export async function workspace(project: ProjectV1 = fixture()): Promise<{ root: string; file: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'iconforge-cli-'));
  const file = join(root, 'project.iconproj');
  await writeFile(file, await encodeProjectArchive(project));
  return { root, file, cleanup: () => rm(root, { recursive: true, force: true }) };
}

export async function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string; json: any }> {
  const out: string[] = [];
  const err: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => { out.push(parts.join(' ')); });
  const error = vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => { err.push(parts.join(' ')); });
  try {
    const code = await runCli(args);
    const stdout = out.join('\n');
    let json: unknown;
    try { json = JSON.parse(stdout); } catch { json = undefined; }
    return { code, stdout, stderr: err.join('\n'), json };
  } finally { log.mockRestore(); error.mockRestore(); }
}

/**
 * The single-file CLI, built once per Vitest run by tests/global-setup.ts. Falls back to a private build when a test
 * file runs outside that setup.
 */
export async function buildBundle(): Promise<{ path: string; cleanup: () => Promise<void> }> {
  const shared = process.env['ICONFORGE_TEST_BUNDLE'];
  if (shared) return { path: shared, cleanup: async () => {} };
  const root = await mkdtemp(join(tmpdir(), 'iconforge-bundle-'));
  const path = join(root, 'iconforge.mjs');
  execFileSync(process.execPath, ['apps/cli/build.mjs', path], { cwd: process.cwd() });
  return { path, cleanup: () => rm(root, { recursive: true, force: true }) };
}
