import { afterEach, describe, expect, it } from 'vitest';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, id, run, workspace } from './test-helpers.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map(fn => fn())); });
const setup = async () => { const w = await workspace(fixture()); cleanups.push(w.cleanup); return w; };

describe('release', () => {
  it('builds a first bundle, then a second one since it with the version the changes need', async () => {
    const { root, file } = await setup();
    const plan = await run(['release', 'plan', file, '--json']);
    expect(plan.json).toMatchObject({ ok: true, previous: null, suggested: '0.1.0', bump: 'minor', added: ['good', 'thin'] });

    const first = join(root, 'v0.1.0');
    const built = await run(['release', 'build', file, '--out', first, '--date', '2026-12-12', '--json']);
    expect(built.code).toBe(0);
    expect((await readdir(first)).sort()).toEqual(['CHANGELOG.md', 'release.json', 'web-svg']);
    expect(await readdir(join(first, 'web-svg'))).toContain('manifest.json');
    const index = JSON.parse(await readFile(join(first, 'release.json'), 'utf8'));
    expect(index).toMatchObject({ releaseIndexVersion: '1', version: '0.1.0', revision: 1, profiles: ['web-svg'] });
    expect(index.icons.map((icon: { name: string }) => icon.name)).toEqual(['good', 'thin']);
    expect(await readFile(join(first, 'CHANGELOG.md'), 'utf8')).toBe('# Changelog\n\n## 0.1.0 (2026-12-12)\n\nFirst release.\n');

    const command = join(root, 'rename.json');
    await writeFile(command, JSON.stringify({ type: 'icon.rename', payload: { iconId: id(10), name: 'better' } }));
    expect((await run(['exec', file, '--command', command])).code).toBe(0);
    const tooSmall = await run(['release', 'plan', file, '--since', first, '--version', '0.1.1', '--json']);
    expect([tooSmall.code, tooSmall.json.error.code]).toEqual([2, 'release.version.too-small']);
    const second = join(root, 'v0.2.0');
    const next = await run(['release', 'build', file, '--since', first, '--out', second, '--date', '2026-12-13', '--json']);
    expect(next.json).toMatchObject({ version: '0.2.0', previous: '0.1.0', bump: 'major', renamed: [{ from: 'good', to: 'better', aliased: false }] });
    expect(await readFile(join(second, 'CHANGELOG.md'), 'utf8')).toBe([
      '# Changelog', '', '## 0.2.0 (2026-12-13)', '', '### Renamed', '', '- good → better (breaking: old name no longer works)', '',
      '## 0.1.0 (2026-12-12)', '', 'First release.', ''].join('\n'));
  });

  it('refuses a missing or foreign previous bundle, an unknown profile and an existing output folder', async () => {
    const { root, file } = await setup();
    const missing = await run(['release', 'plan', file, '--since', join(root, 'nope'), '--json']);
    expect([missing.code, missing.json.error.code]).toEqual([2, 'release.previous.not-found']);
    await writeFile(join(root, 'release.json'), JSON.stringify({ releaseIndexVersion: '1', projectId: id(2), version: '1.0.0', revision: 1,
      projectSha256: 'a'.repeat(64), profiles: [], icons: [] }));
    const foreign = await run(['release', 'plan', file, '--since', root, '--json']);
    expect([foreign.code, foreign.json.error.code]).toEqual([2, 'release.previous.other-project']);
    expect((await run(['release', 'plan', file, '--profile', 'nope'])).code).toBe(2);
    expect((await run(['release', 'build', file, '--out', root])).code).toBe(2);
    expect((await run(['release', 'publish', file])).code).toBe(2);
  });
});
