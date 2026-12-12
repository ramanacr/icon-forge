import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { unzipSync } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import { decodePng } from '../../../packages/export-raster/src/png.js';
import { decodeIco } from '../../../packages/export-ico/src/index.js';
import type { IRasterizer } from '../../../packages/export-raster/src/index.js';
import { RASTER_GOLDEN_CASES } from './raster-golden.js';
import { nodeRasterizer } from './node-rasterizer.js';
import { compileIcoProfile, compilePngProfile, compileProfile, packageBuild, CompileSelfCheckError, rasterCompilerVersion } from '../../../packages/compiler-core/src/index.js';
import { encodeBuildArchive } from '../../../packages/persistence/src/file-save.js';

const hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const hashesPath = resolve('tests/fixtures/compiler/raster-golden-hashes.json');
let rasterizer: IRasterizer;
beforeAll(async () => { rasterizer = await nodeRasterizer(); });

describe('raster compiler goldens (WU-20, WU-21)', () => {
  it('matches the committed hashes (UPDATE_GOLDENS=1 regenerates)', async () => {
    const out: Record<string, Record<string, unknown>> = {};
    for (const [name, golden] of Object.entries(RASTER_GOLDEN_CASES)) {
      out[name] = {};
      for (const profile of golden.profiles) {
        const build = compileProfile(golden.project, profile, rasterizer);
        out[name]![profile] = { manifestSha256: hex(build.manifestBytes),
          artifacts: Object.fromEntries(Object.entries(build.artifacts).map(([path, bytes]) => [path, hex(bytes)])) };
      }
    }
    if (process.env.UPDATE_GOLDENS === '1') await writeFile(hashesPath, `${JSON.stringify(out, null, 2)}\n`);
    expect(out).toEqual(JSON.parse(await readFile(hashesPath, 'utf8')));
  });

  it('writes sorted PNG artifacts that decode to the requested sizes with transparency and no time chunk', () => {
    const { project } = RASTER_GOLDEN_CASES['minimal-1-icon']!;
    const build = compilePngProfile(project, 'web-png', rasterizer);
    expect(Object.keys(build.artifacts)).toEqual(['ATTRIBUTIONS.md', 'LICENSES.txt', 'box-16.png', 'box-32.png', 'box-64.png']);
    expect(build.manifest.compilerVersion).toBe(rasterCompilerVersion(rasterizer));
    expect(build.manifest.compilerVersion).toMatch(/^0\.3\.0\+wasm\.resvg-[0-9a-f]{16}$/);
    const decoded = decodePng(build.artifacts['box-32.png']!);
    expect([decoded.width, decoded.height]).toEqual([32, 32]);
    expect(decoded.chunks).not.toContain('tIME');
    expect(decoded.rgba[3]).toBe(0);
    expect(Array.from(decoded.rgba.slice((16 * 32 + 16) * 4, (16 * 32 + 16) * 4 + 4))).toEqual([0, 0, 0, 255]);
  });

  it('theme selects token values and padding insets the artwork', () => {
    const tokens = RASTER_GOLDEN_CASES['tokenized-colors']!.project;
    const pixel = (profile: string): number[] => {
      const png = compilePngProfile(tokens, profile, rasterizer).artifacts['palette-64.png']!;
      const { rgba } = decodePng(png); const at = (32 * 64 + 32) * 4;
      return Array.from(rgba.slice(at, at + 4));
    };
    expect(pixel('light-png')).toEqual([0, 0x57, 0xb8, 255]);
    expect(pixel('dark-png')).toEqual([0x6c, 0xb2, 0xff, 255]);
    const padded = decodePng(compilePngProfile(RASTER_GOLDEN_CASES.filled!.project, 'web-png', rasterizer).artifacts['badge-96.png']!);
    expect(padded.rgba[(2 * 96 + 48) * 4 + 3]).toBe(0);
    expect(padded.rgba[(48 * 96 + 48) * 4 + 3]).toBe(255);
  });

  it('renders non-square sources as squares for ICO and includes variants in path order', () => {
    const { project } = RASTER_GOLDEN_CASES['non-square-variants']!;
    const png = compilePngProfile(project, 'web-png', rasterizer);
    expect(Object.keys(png.artifacts).filter(path => path.endsWith('.png'))).toEqual(['box-16.png', 'box-40.png', 'box-bare-16.png', 'box-bare-40.png']);
    expect(decodePng(png.artifacts['box-40.png']!).height).toBe(28);
    const ico = compileIcoProfile(project, 'app-ico', rasterizer);
    expect(Object.keys(ico.artifacts).filter(path => path.endsWith('.ico'))).toEqual(['box-bare.ico', 'box.ico']);
    expect(decodeIco(ico.artifacts['box.ico']!).map(frame => frame.size)).toEqual([16, 32, 64]);
  });

  it('draws PNG and ICO sizes from the nearest optical-size master and writes no artifacts for the master itself', () => {
    const project = structuredClone(RASTER_GOLDEN_CASES['minimal-1-icon']!.project);
    const icon = project.icons[0]!;
    // A blank 16px master: any frame drawn from it is fully transparent, so the test can see which drawing was used.
    icon.variants = [{ id: '0198e09b-a810-7000-8000-000000005f01', name: 'small', dimensions: { size: 16 }, opticalMaster: true,
      overrides: icon.nodes.map(node => ({ op: 'hide' as const, nodeId: node.id })) }];
    const blank = (rgba: Uint8Array): boolean => rgba.every((value, index) => index % 4 !== 3 || value === 0);
    const png = compilePngProfile(project, 'web-png', rasterizer);
    expect(Object.keys(png.artifacts).filter(path => path.endsWith('.png'))).toEqual(['box-16.png', 'box-32.png', 'box-64.png']);
    expect(blank(decodePng(png.artifacts['box-16.png']!).rgba)).toBe(true);
    expect(blank(decodePng(png.artifacts['box-32.png']!).rgba)).toBe(false);
    const ico = compileIcoProfile(project, 'app-ico', rasterizer);
    expect(Object.keys(ico.artifacts).filter(path => path.endsWith('.ico'))).toEqual(['box.ico']);
    const frames = decodeIco(ico.artifacts['box.ico']!);
    expect(frames.map(frame => [frame.size, blank(frame.rgba)])).toEqual([[16, true], [32, false], [48, false], [64, false], [256, false]]);
  });

  it('fails the whole compile with diagnostics when any stage fails and returns no partial build', () => {
    const { project } = RASTER_GOLDEN_CASES['outline-24']!;
    let calls = 0;
    const broken = { wasmSha256: 'a'.repeat(64), render: (svg: string, size: number) => {
      if (++calls === 7) return { png: new Uint8Array([1, 2, 3]), width: size, height: size };
      return rasterizer.render(svg, size);
    } };
    let caught: unknown;
    try { compilePngProfile(project, 'web-png', broken); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(CompileSelfCheckError);
    expect((caught as CompileSelfCheckError).diagnostics[0]).toMatchObject({ code: 'compile.raster.invalid-png' });
    expect(() => compileProfile(project, 'web-png')).toThrow(/raster\.wasm-unavailable/);
    expect(() => compilePngProfile({ ...project, exportProfiles: [{ ...project.exportProfiles[0]!, options: { sizes: [8], theme: 'light', padding: 0 } } as never] }, 'web-png', rasterizer)).toThrow(/png\.sizes\.invalid/);
    expect(() => compileIcoProfile(project, 'web-png', rasterizer)).toThrow(/compile\.profile\.unsupported/);
  });

  it('packages deterministically: manifest and licences included, entries ordered, identical to the persistence packager', () => {
    const { project } = RASTER_GOLDEN_CASES['unicode-names-ordering']!;
    const build = compileProfile(project, 'app-ico', rasterizer);
    const zip = packageBuild(build);
    expect(Object.keys(unzipSync(zip))).toEqual([...Object.keys(build.artifacts), 'manifest.json'].sort());
    expect(Buffer.from(packageBuild(compileProfile(project, 'app-ico', rasterizer))).equals(Buffer.from(zip))).toBe(true);
    expect(Buffer.from(encodeBuildArchive(build.artifacts, build.manifestBytes)).equals(Buffer.from(zip))).toBe(true);
  });
});
