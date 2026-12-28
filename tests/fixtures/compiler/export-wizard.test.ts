import { describe, expect, it } from 'vitest';
import { GOLDEN_CASES } from './golden.js';
import { unzipSync } from 'fflate';
import { compileProfile, packageBuild } from '../../../packages/compiler-core/src/index.js';
import { DEFAULT_ADVANCED, EXPORT_TARGETS, RASTER_UNAVAILABLE_REASON, defaultPackageName, exportCards, licenceImpactSummary, planExport, planExportWith } from '../../../apps/web/src/export-wizard.js';
import { compileFrameworkPackages } from '../../../packages/compiler-core/src/index.js';
import { nodeRasterizer } from './node-rasterizer.js';

const project = GOLDEN_CASES['outline-24']!.project;

describe('export wizard model', () => {
  it('lists every target; Font is enabled (WU-32) but compiles only through the worker', () => {
    expect(EXPORT_TARGETS.map(card => card.target)).toEqual(['svg', 'sprite', 'project', 'png', 'ico', 'font', 'framework']);
    const plan = planExport(project, 'font');
    expect(plan.error).toMatch(/font\.compiler-async/);
    expect(plan.files).toEqual([]);
    expect(EXPORT_TARGETS.filter(card => card.unavailable)).toEqual([]);
  });

  it('disables PNG and ICO with a reason once the raster engine failed, leaving other targets usable', () => {
    const cards = exportCards(true);
    expect(cards.filter(card => card.unavailable).map(card => card.target)).toEqual(['png', 'ico']);
    expect(cards.find(card => card.target === 'png')!.unavailable).toBe(RASTER_UNAVAILABLE_REASON);
    expect(exportCards(false).filter(card => card.unavailable)).toEqual([]);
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

  it('plans framework packages from the wizard SVG profile with a package name made from the project name', async () => {
    expect(defaultPackageName('Medical')).toBe('medical-icons');
    expect(defaultPackageName('Acme Icons!')).toBe('acme-icons');
    expect(defaultPackageName('!!!')).toBe('icons');
    const plan = planExport(project, 'framework', { ...DEFAULT_ADVANCED, frameworks: ['react', 'web-component'] });
    expect(plan.error).toBeNull();
    const paths = plan.files.map(file => file.path);
    expect(paths).toContain('react/package.json');
    expect(paths).toContain('web-component/package.json');
    expect(paths.some(path => path.startsWith('vue/') || path.startsWith('angular/'))).toBe(false);
    const files = unzipSync(plan.archive!);
    const name = defaultPackageName(project.name);
    expect(JSON.parse(new TextDecoder().decode(files['react/package.json'])).name).toBe(`${name}-react`);
    // The worker path hands the same options to the same compiler, so its bytes match the in-process plan.
    const viaWorker = await planExportWith(project, 'framework', { ...DEFAULT_ADVANCED, frameworks: ['react', 'web-component'] }, 0,
      async (scoped, profileName, framework) => {
        expect(framework).toEqual({ frameworks: ['react', 'web-component'], packageName: name, version: '0.1.0', elementPrefix: 'if' });
        const build = compileFrameworkPackages(scoped, profileName, framework!);
        return { artifacts: build.artifacts, manifestBytes: build.manifestBytes, archive: packageBuild(build) };
      });
    expect(viaWorker.archive).toEqual(plan.archive);
  });

  it('explains framework option mistakes and packages nothing', () => {
    const plan = (change: Partial<typeof DEFAULT_ADVANCED>) => planExport(project, 'framework', { ...DEFAULT_ADVANCED, ...change });
    expect(plan({ frameworks: [] }).error).toBe('Choose at least one framework.');
    expect(plan({ packageName: 'Bad Name' }).error).toMatch(/lower-case npm name/);
    expect(plan({ packageVersion: 'one' }).error).toBe('The version must look like 1.2.3.');
    expect(plan({ elementPrefix: '9x' }).error).toMatch(/element prefix/);
    expect(plan({ frameworks: [] }).archive).toBeNull();
    expect(plan({ packageName: '@acme/icons', packageVersion: '2.0.0' }).error).toBeNull();
  });
});

describe('empty icons (ADR-037)', () => {
  const empty = (n: number) => ({ ...project.icons[0]!, id: `0198e09b-a810-7000-8000-0000000fe00${n}`, name: `blank-${n}`, nodes: [], variants: [],
    provenanceIds: [] });
  const withEmpty = { ...project, icons: [...project.icons, empty(1), empty(2)] };
  const paths = (target: 'svg' | 'sprite', icons: typeof project, includeEmpty = false) =>
    planExport(icons, target, { ...DEFAULT_ADVANCED, includeEmpty }).files.map(file => file.path);

  it('leaves them out of a build and says how many, so the files equal those of the set without them', () => {
    const plan = planExport(withEmpty, 'svg');
    expect(plan.error).toBeNull();
    expect(plan.emptyIcons).toBe(2);
    expect(plan.manifestBytes).toEqual(planExport(project, 'svg').manifestBytes);
    expect(planExport(project, 'svg').emptyIcons).toBeUndefined();
  });

  it('includes them on request', () => {
    expect(paths('svg', withEmpty, true)).toContain('blank-1.svg');
    expect(paths('svg', withEmpty)).not.toContain('blank-1.svg');
    expect(planExport(withEmpty, 'svg', { ...DEFAULT_ADVANCED, includeEmpty: true }).emptyIcons).toBe(2);
  });

  it('always keeps them in the project file', () => {
    const plan = planExport(withEmpty, 'project');
    expect(plan.emptyIcons).toBeUndefined();
    expect(plan.totalBytes).toBeGreaterThan(planExport(project, 'project').totalBytes);
  });

  it('refuses a build when every icon is empty', () => {
    const plan = planExport({ ...project, icons: [empty(1)] }, 'sprite');
    expect(plan.error).toBe('Every icon is empty. Draw something, or include empty icons.');
    expect(plan.emptyIcons).toBe(1);
  });
});
