import { describe, expect, it } from 'vitest';
import { GOLDEN_CASES } from '../../../tests/fixtures/compiler/golden.js';
import { EXPORT_TARGETS, licenceImpactSummary, planExport } from './export-wizard.js';

const project = GOLDEN_CASES['outline-24']!.project;

describe('export wizard model', () => {
  it('lists every target and disables unavailable ones with a reason', () => {
    expect(EXPORT_TARGETS.map(card => card.target)).toEqual(['svg', 'sprite', 'project', 'png', 'ico', 'font']);
    for (const target of ['png', 'ico', 'font'] as const) {
      const plan = planExport(project, target);
      expect(plan.error).toMatch(/arrives with/);
      expect(plan.files).toEqual([]);
    }
  });

  it('previews file list, exact size and licence files for SVG and sprite', () => {
    const svg = planExport(project, 'svg');
    expect(svg.error).toBeNull();
    expect(svg.files.map(file => file.path)).toEqual(expect.arrayContaining(['ATTRIBUTIONS.md', 'LICENSES.txt', 'manifest.json']));
    expect(svg.files).toHaveLength(project.icons.length + 3);
    expect(svg.totalBytes).toBe(svg.files.reduce((sum, file) => sum + file.bytes, 0));
    expect(planExport(project, 'sprite', { precision: 1, idPrefix: 'x-' }).files.map(file => file.path))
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
