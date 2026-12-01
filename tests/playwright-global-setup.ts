import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const bundle = resolve('apps/cli/dist/iconforge.mjs');
const sourceRoots = ['apps/cli', ...readdirSync('packages').map(name => join('packages', name))];
const skipped = new Set(['node_modules', 'dist', 'pkg', 'target', 'tests']);

function newestSource(dir: string): number {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (skipped.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) newest = Math.max(newest, newestSource(path));
    else if (/\.(ts|mjs|json)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) newest = Math.max(newest, statSync(path).mtimeMs);
  }
  return newest;
}

/** Playwright parity specs shell out to apps/cli/dist/iconforge.mjs; build it when missing or older than any CLI/package source (mirrors tests/global-setup.ts for Vitest). */
export default function setup(): void {
  if (existsSync(bundle)) {
    const built = statSync(bundle).mtimeMs;
    if (!sourceRoots.some(root => newestSource(root) > built)) return;
  }
  execFileSync(process.execPath, ['apps/cli/build.mjs'], { cwd: process.cwd(), stdio: 'inherit' });
}
