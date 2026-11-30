import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** WU-38 / B-07: the licence gate rejects unlisted licences and packages, in production and in the full tree. */
const run = async (report: unknown, ...flags: string[]): Promise<{ ok: boolean; output: string }> => {
  const dir = await mkdtemp(join(tmpdir(), 'iconforge-licenses-'));
  try {
    const file = join(dir, 'report.json');
    await writeFile(file, JSON.stringify(report));
    try { return { ok: true, output: execFileSync(process.execPath, ['scripts/check-prod-licenses.mjs', ...flags, file], { encoding: 'utf8' }) }; }
    catch (error) { return { ok: false, output: String((error as { stderr?: unknown }).stderr) }; }
  } finally { await rm(dir, { recursive: true, force: true }); }
};
const entry = (name: string): { name: string; versions: string[] } => ({ name, versions: ['1.0.0'] });

describe('dependency licence policy', () => {
  it('passes allowlisted licences and the one shipped MPL-2.0 WASM exception', async () => {
    expect((await run({ MIT: [entry('a')], 'MPL-2.0': [entry('@resvg/resvg-wasm')] })).ok).toBe(true);
  });

  it('rejects an unlisted licence, and an unlisted MPL-2.0 package, in production', async () => {
    expect((await run({ 'GPL-3.0': [entry('copyleft')] })).output).toContain('copyleft@1.0.0 (GPL-3.0)');
    expect((await run({ 'MPL-2.0': [entry('other-mpl')] })).ok).toBe(false);
  });

  it('keeps dev-tool exceptions out of the production check', async () => {
    const report = { 'MPL-2.0': [entry('axe-core')], 'BlueOak-1.0.0': [entry('glob')] };
    expect((await run(report)).ok).toBe(false);
    expect((await run(report, '--all')).ok).toBe(true);
  });

  it('fails the full-tree check for a new package under a listed licence or an unlisted licence', async () => {
    expect((await run({ 'BlueOak-1.0.0': [entry('brand-new-tool')] }, '--all')).output).toContain('brand-new-tool');
    expect((await run({ 'AGPL-3.0': [entry('axe-core')] }, '--all')).ok).toBe(false);
    expect((await run({ 'MPL-2.0': [entry('lightningcss-darwin-arm64')] }, '--all')).ok).toBe(true);
  });

  it('evaluates SPDX expressions: AND needs every term allowed, OR needs one, anything exotic is not allowed', async () => {
    expect((await run({ '(Apache-2.0 AND BSD-3-Clause)': [entry('both')], '(MIT OR GPL-3.0)': [entry('either')], 'MIT AND ISC': [entry('plain')] })).ok).toBe(true);
    for (const license of ['(MIT AND GPL-3.0)', 'GPL-3.0 OR AGPL-3.0', '(MIT OR (GPL-3.0 AND ISC))', 'MIT AND', 'MIT WITH Classpath-exception-2.0']) {
      expect((await run({ [license]: [entry('x')] })).ok, license).toBe(false);
    }
  });

  it('rejects an empty or malformed report', async () => {
    expect((await run({}, '--all')).ok).toBe(false);
    expect((await run({ MIT: 'x' })).ok).toBe(false);
  });
});
