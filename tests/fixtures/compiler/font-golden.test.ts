import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { compileFontProfile, FONT_COMPILER_VERSION, type FontCompilePorts } from '../../../packages/compiler-core/src/font-profile.js';
import { CompileSelfCheckError, compileProfile, packageBuild } from '../../../packages/compiler-core/src/index.js';
import { encodeProjectArchive } from '../../../packages/persistence/src/index.js';
import { runCli } from '../../../apps/cli/src/main.js';
import { FONT_GOLDEN_CASES } from './font-golden.js';
import { GOLDEN_CASES } from './golden.js';
import { nodeFontPorts } from './node-font.js';

// Independent reader (CE font verification): fontkit, resolved from the export-font package that pins it.
interface ReaderGlyph { id: number; name: string; advanceWidth: number; bbox: { minX: number; maxX: number; minY: number; maxY: number } }
interface ReaderFont { familyName: string; unitsPerEm: number; glyphForCodePoint(codepoint: number): ReaderGlyph; layout(text: string): { glyphs: ReaderGlyph[] } }
const fontkit = createRequire(resolve('packages/export-font/package.json'))('fontkit') as { create(bytes: Buffer): ReaderFont };
const hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const hashesPath = resolve('tests/fixtures/compiler/font-golden-hashes.json');
const directories: string[] = [];
let ports: FontCompilePorts;
beforeAll(async () => { ports = await nodeFontPorts(); });
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

describe('font profile compiler (WU-31)', () => {
  it('matches the committed hashes (UPDATE_GOLDENS=1 regenerates) and repeats byte for byte', async () => {
    const out: Record<string, Record<string, unknown>> = {};
    for (const [name, golden] of Object.entries(FONT_GOLDEN_CASES)) {
      out[name] = {};
      for (const profile of golden.profiles) {
        const build = await compileFontProfile(golden.project, profile, ports);
        const again = await compileFontProfile(structuredClone(golden.project), profile, ports);
        expect(packageBuild(again)).toEqual(packageBuild(build));
        out[name]![profile] = { manifestSha256: hex(build.manifestBytes),
          artifacts: Object.fromEntries(Object.entries(build.artifacts).map(([path, bytes]) => [path, hex(bytes)])) };
      }
    }
    if (process.env.UPDATE_GOLDENS === '1') await writeFile(hashesPath, `${JSON.stringify(out, null, 2)}\n`);
    expect(out).toEqual(JSON.parse(await readFile(hashesPath, 'utf8')));
  });

  it('emits fonts, CSS, demo, licences and a glyph manifest that an independent reader agrees with', async () => {
    const { project } = FONT_GOLDEN_CASES['unicode-names-ordering']!;
    const build = await compileFontProfile(project, 'web-font', ports);
    expect(Object.keys(build.artifacts)).toEqual(['ATTRIBUTIONS.md', 'LICENSES.txt', 'demo.html', 'fonts/icons.otf',
      'fonts/icons.ttf', 'fonts/icons.woff2', 'icons.css']);
    expect(build.manifest.compilerVersion).toMatch(new RegExp(`^${FONT_COMPILER_VERSION.replace(/\./g, '\\.')}\\+wasm\\.outline-[0-9a-f]{16}\\.woff2-749b5bd6a56b4e81$`));
    // Persisted U+E100 is kept; the rest fill free codepoints from puaStart in name order.
    expect(build.glyphs.map(glyph => [glyph.name, glyph.codepoint.toString(16), glyph.ligature])).toEqual([
      ['a-1', 'e101', 'a-1'], ['a-b', 'e102', 'a-b'], ['a1', 'e103', 'a1'], ['ab', 'e104', 'ab'], ['cafe', 'e100', 'coffee'],
      ['nihongo', 'e105', 'nihongo'], ['zeta', 'e106', 'zeta']]);
    expect(build.manifest.glyphs?.find(glyph => glyph.name === 'zeta')).toEqual({ name: 'zeta', glyph: 'zeta_glyph', codepoint: 0xe106, ligature: 'zeta' });
    const cafeId = project.icons.find(icon => icon.name === 'cafe')!.id;
    expect(Object.keys(build.assignedCodepoints)).toHaveLength(6);
    expect(build.assignedCodepoints[cafeId]).toBeUndefined();
    for (const path of ['fonts/icons.otf', 'fonts/icons.ttf', 'fonts/icons.woff2']) {
      const font = fontkit.create(Buffer.from(build.artifacts[path]!));
      expect(font.familyName).toBe('IconForge Golden');
      expect(font.unitsPerEm).toBe(1000);
      const cafe = font.glyphForCodePoint(0xe100);
      expect(cafe.advanceWidth).toBe(900);
      expect(Math.round(cafe.bbox.minX)).toBe(50);
      expect(font.glyphForCodePoint(0xe106).name).toBe(path.endsWith('.ttf') ? font.glyphForCodePoint(0xe106).name : 'zeta_glyph');
      const run = font.layout('coffee');
      expect(run.glyphs.map(glyph => glyph.id)).toEqual([cafe.id]);
      // The glyph sits within [descender, ascender] = [-125, 875].
      expect(cafe.bbox.minY).toBeGreaterThanOrEqual(-125);
      expect(cafe.bbox.maxY).toBeLessThanOrEqual(875);
    }
    const css = new TextDecoder().decode(build.artifacts['icons.css']);
    expect(css).toContain('src: url("fonts/icons.woff2") format("woff2"), url("fonts/icons.otf") format("opentype"), url("fonts/icons.ttf") format("truetype");');
    expect(css).toContain('.if-cafe::before { content: "\\e100"; }');
    expect(css).toContain('font-feature-settings: "liga";');
    const demo = new TextDecoder().decode(build.artifacts['demo.html']);
    expect(demo).toContain('<link rel="stylesheet" href="icons.css">');
    expect(demo).not.toMatch(/<script|\son[a-z]+=/i);
    expect(demo).toContain('<code>U+E100</code>');
  });

  it('maps viewBox units to font units with a uniform grid scale and the descender baseline', async () => {
    const { project } = FONT_GOLDEN_CASES.variants!;
    const build = await compileFontProfile(project, 'web-font', ports);
    expect(build.glyphs.map(glyph => glyph.name)).toEqual(['box', 'box-small']);
    const font = fontkit.create(Buffer.from(build.artifacts['fonts/icons.otf']!));
    // rect 2..22 in a 24×16 viewBox, grid 24: scale 1000/24, viewBox bottom (y 16) on the descender (-125).
    const box = font.glyphForCodePoint(0xe000).bbox;
    expect([box.minX, box.maxX, box.minY, box.maxY].map(Math.round)).toEqual([83, 917, -375, 458]);
    const small = font.glyphForCodePoint(0xe001).bbox;
    expect([small.minX, small.maxX].map(Math.round)).toEqual([250, 750]);
    expect(Math.round(small.minY)).toBe(-125 + Math.round((16 - 12) * 1000 / 24));
  });

  it('fails without a partial build on duotone, dashes, duplicate codepoints and invalid options', async () => {
    const duotone = structuredClone(FONT_GOLDEN_CASES.duotone!.project);
    const profile = duotone.exportProfiles[0]!;
    if (profile.target !== 'font') throw new Error('fixture');
    delete profile.options.mergeLayers;
    await expect(compileFontProfile(duotone, 'merged', ports)).rejects.toSatisfy((error: unknown) =>
      error instanceof CompileSelfCheckError && error.diagnostics.every(item => item.code === 'font.duotone-unsupported' && item.path === 'layers'));
    const outline = structuredClone(FONT_GOLDEN_CASES['outline-24']!.project);
    outline.icons[0]!.font = { codepoint: 0xe000 };
    outline.icons[1]!.font = { codepoint: 0xe000 };
    await expect(compileFontProfile(outline, 'web-font', ports)).rejects.toThrow(/font\.codepoint\.duplicate/);
    const dashed = structuredClone(FONT_GOLDEN_CASES['outline-24']!.project);
    const node = dashed.icons[0]!.nodes[0]!;
    if ('stroke' in node && node.stroke) node.stroke.dash = [1, 1];
    await expect(compileFontProfile(dashed, 'web-font', ports)).rejects.toThrow(/font\.dash-unsupported/);
    await expect(compileFontProfile(FONT_GOLDEN_CASES['outline-24']!.project, 'web-font', { outline: ports.outline }))
      .rejects.toThrow('font.woff2-unavailable');
    await expect(compileFontProfile(FONT_GOLDEN_CASES['outline-24']!.project, 'web-font', { ...ports, woff2Wasm: new Uint8Array([0, 97, 115, 109]) }))
      .rejects.toThrow('font.woff2-unavailable: hash mismatch');
    const prefix = structuredClone(FONT_GOLDEN_CASES['outline-24']!.project);
    (prefix.exportProfiles[0]!.options as { cssPrefix: string }).cssPrefix = 'Bad Prefix';
    await expect(compileFontProfile(prefix, 'web-font', ports)).rejects.toThrow('font.css-prefix.invalid');
    expect(() => compileProfile(FONT_GOLDEN_CASES['outline-24']!.project, 'web-font')).toThrow('font.compiler-async');
    expect(GOLDEN_CASES.duotone).toBeDefined();
  });

  it('CLI compiles and checks font profiles with the in-process bytes, from source and from the bundle', async () => {
    const root = await mkdtemp(join(tmpdir(), 'iconforge-font-cli-'));
    directories.push(root);
    const built = join(root, 'iconforge.mjs');
    execFileSync(process.execPath, ['apps/cli/build.mjs', built], { cwd: process.cwd() });
    const golden = FONT_GOLDEN_CASES.filled!;
    const input = join(root, 'project.iconproj');
    await writeFile(input, await encodeProjectArchive(golden.project));
    const expected = await compileFontProfile(golden.project, 'web-font', ports);
    const out = join(root, 'src-out');
    expect(await runCli(['compile', input, '--profile', 'web-font', '--out', out])).toBe(0);
    for (const [path, bytes] of [...Object.entries(expected.artifacts), ['manifest.json', expected.manifestBytes] as const]) {
      expect(await readFile(join(out, path))).toEqual(Buffer.from(bytes));
    }
    expect(await runCli(['compile', input, '--profile', 'web-font', '--out', out, '--check'])).toBe(0);
    const bundled = join(root, 'bundle-out');
    execFileSync(process.execPath, [built, 'compile', input, '--profile', 'web-font', '--out', bundled]);
    execFileSync(process.execPath, [built, 'compile', input, '--profile', 'web-font', '--out', out, '--check']);
    expect(await readFile(join(bundled, 'fonts/icons.woff2'))).toEqual(Buffer.from(expected.artifacts['fonts/icons.woff2']!));
  }, 60_000);
});
