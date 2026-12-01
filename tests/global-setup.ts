import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Builds the single-file CLI once per Vitest run; test files read it from ICONFORGE_TEST_BUNDLE. */
export default function setup(): (() => void) | undefined {
  if (process.env['ICONFORGE_TEST_BUNDLE']) return undefined; // nested run (e.g. the timezone suite) reuses the parent's bundle
  const root = mkdtempSync(join(tmpdir(), 'iconforge-bundle-'));
  const path = join(root, 'iconforge.mjs');
  execFileSync(process.execPath, ['apps/cli/build.mjs', path], { cwd: process.cwd() });
  process.env['ICONFORGE_TEST_BUNDLE'] = path;
  return () => { delete process.env['ICONFORGE_TEST_BUNDLE']; rmSync(root, { recursive: true, force: true }); };
}
