import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { compileProfile } from '../../../packages/compiler-core/src/index.js';
import { encodeProjectArchive } from '../../../packages/persistence/src/index.js';
import { runCli } from '../../../apps/cli/src/main.js';
import { RASTER_GOLDEN_CASES } from './raster-golden.js';
import { nodeRasterizer } from './node-rasterizer.js';

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

describe('CLI raster compile', () => {
  it('compiles PNG and ICO profiles with the bytes of the in-process compiler, from source and from the bundle', async () => {
    const root = await mkdtemp(join(tmpdir(), 'iconforge-raster-cli-'));
    directories.push(root);
    const built = join(root, 'iconforge.mjs');
    execFileSync(process.execPath, ['apps/cli/build.mjs', built], { cwd: process.cwd() });
    const rasterizer = await nodeRasterizer();
    const golden = RASTER_GOLDEN_CASES['non-square-variants']!;
    const input = join(root, 'project.iconproj');
    await writeFile(input, await encodeProjectArchive(golden.project));
    for (const profile of golden.profiles) {
      const expected = compileProfile(golden.project, profile, rasterizer);
      const out = join(root, `src-${profile}`);
      expect(await runCli(['compile', input, '--profile', profile, '--out', out])).toBe(0);
      for (const [path, bytes] of [...Object.entries(expected.artifacts), ['manifest.json', expected.manifestBytes] as const]) {
        expect(await readFile(join(out, path))).toEqual(Buffer.from(bytes));
      }
      expect(await runCli(['compile', input, '--profile', profile, '--out', out, '--check'])).toBe(0);
      const bundled = join(root, `bundle-${profile}`);
      execFileSync(process.execPath, [built, 'compile', input, '--profile', profile, '--out', bundled], { cwd: process.cwd() });
      expect(execFileSync(process.execPath, [built, 'compile', input, '--profile', profile, '--out', bundled, '--check'])).toHaveLength(0);
      for (const path of Object.keys(expected.artifacts)) {
        expect(await readFile(join(bundled, path))).toEqual(Buffer.from(expected.artifacts[path]!));
      }
    }
  });
});
