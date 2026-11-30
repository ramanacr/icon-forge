import { describe, expect, it } from 'vitest';
import { GOLDEN_CASES } from './golden.js';
import { unzipSync } from 'fflate';
import { compileProfile, packageBuild } from '../../../packages/compiler-core/src/index.js';
import { DEFAULT_ADVANCED, EXPORT_TARGETS, RASTER_UNAVAILABLE_REASON, exportCards, licenceImpactSummary, planExport, planExportWith } from '../../../apps/web/src/export-wizard.js';
import { nodeRasterizer } from './node-rasterizer.js';

const project = GOLDEN_CASES['outline-24']!.project;

describe('export wizard model', () => {
  it('lists every target and disables unavailable ones with a reason', () => {
    expect(EXPORT_TARGETS.map(card => card.target)).toEqual(['svg', 'sprite', 'project', 'png', 'ico', 'font']);
    const plan = planExport(project, 'font');
    expect(plan.error).toMatch(/arrives with/);
    expect(plan.files).toEqual([]);
    expect(EXPORT_TARGETS.filter(card => card.unavailable).map(card => card.target)).toEqual(['font']);
  });

  it('disables PNG and ICO with a reason once the raster engine failed, leaving other targets usable', () => {
    const cards = exportCards(true);
    expect(cards.filter(card => card.unavailable).map(card => card.target)).toEqual(['png', 'ico', 'font']);
    expect(cards.find(card => card.target === 'png')!.unavailable).toBe(RASTER_UNAVAILABLE_REASON);
    expect(exportCards(false).filter(card => card.unavailable).map(card => card.target)).toEqual(['font']);
  });

  it('plans PNG and ICO through a compile callback, packages once, and offers nothing when a stage fails', async () => {
    const rasterizer = await nodeRasterizer();
    const compile = async (scoped: typeof project, name: string) => {
      const build = compileProfile(scoped, name, rasterizer);
      return { artifacts: build.artifacts, manifestBytes: build.manifestBytes, archive: packageBuild(build) };
    };
    const advanced = { ...DEFAULT_ADVANCED, pngSizes: [16, 32], icoSizes: [16, 48], theme: 'dark' as const, padding: 10 };
    const png = await planExportWith(project, 'png', advanced, 0, compile);
    expect(png.error).toBeNull();
    expect(png.files).toHaveLength(project.icons.length * 2 + 3);
    expect(png.filename).toMatch(/-png\.zip$/);
    expect(Object.keys(unzipSync(png.archive!))).toContain('icon-00-32.png');
    const ico = await planExportWith(project, 'ico', advanced, 0, compile);
    expect(ico.files.map(file => file.path)).toContain('icon-23.ico');
    const empty = await planExportWith(project, 'png', { ...advanced, pngSizes: [] }, 0, compile);
    expect(empty.error).toBe('Choose at least one size.');
    expect(empty.archive).toBeNull();
    const down = await planExportWith(project, 'png', advanced, 0, async () => { throw new TypeError('raster.wasm-unavailable: HTTP 404'); });
    expect(down).toMatchObject({ rasterUnavailable: true, error: RASTER_UNAVAILABLE_REASON, archive: null, artifacts: null });
    expect(planExport(project, 'png').rasterUnavailable).toBe(true);
  });

  it('previews file list, exact size and licence files for SVG and sprite', () => {
    const svg = planExport(project, 'svg');
    expect(svg.error).toBeNull();
    expect(svg.files.map(file => file.path)).toEqual(expect.arrayContaining(['ATTRIBUTIONS.md', 'LICENSES.txt', 'manifest.json']));
    expect(svg.files).toHaveLength(project.icons.length + 3);
    expect(svg.totalBytes).toBe(svg.files.reduce((sum, file) => sum + file.bytes, 0));
    expect(planExport(project, 'sprite', { ...DEFAULT_ADVANCED, precision: 1, idPrefix: 'x-' }).files.map(file => file.path))
      .toEqual(['ATTRIBUTIONS.md', 'LICENSES.txt', 'manifest.json', 'sprite.svg', 'usage.html']);
    expect(licenceImpactSummary(svg.licence)).toMatch(/No third-party licences/);
  });

  it('warns about UNKNOWN licences and refuses empty sets', () => {
    const unknown = structuredClone(project);
    unknown.provenance = [{ id: unknown.id, source: 'somewhere', modified: false }];
    unknown.icons[0]!.provenanceIds = [unknown.id];
    expect(planExport(unknown, 'svg').warnings[0]).toMatch(/Licence unknown for 1 icon/);
    expect(planExport({ ...project, icons: [] }, 'svg').error).toMatch(/at least one icon/);
  });

  it('reports the project file size as an upper bound', () => {
    const plan = planExport(project, 'project', undefined, 1000);
    expect(plan.sizeKind).toBe('upper-bound');
    expect(plan.filename.endsWith('.iconproj')).toBe(true);
  });
});
