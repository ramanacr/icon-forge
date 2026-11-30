import { describe, expect, it } from 'vitest';
import { canonicalizeSvgAst } from '../../../packages/import-svg/src/canonicalize.js';
import { parseSvgAst } from '../../../packages/import-svg/src/safe-ast.js';
import type { ProjectV1 } from '../../../packages/project-model/src/types.js';
import { SAFE_AREA_RULE, validateIconRules } from '../../../packages/rules/src/index.js';
import { STARTER_LIBRARY } from '../../../apps/web/src/starter-library.data.js';
import { filterStarters, starterCategories, starterSvg } from '../../../apps/web/src/starter-library.js';

const designSystem: ProjectV1['designSystem'] = {
  grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 },
  style: 'outline', stroke: { width: 1.75, cap: 'round', join: 'round', miterLimit: 4 },
  cornerRadius: 2, defaultPaintToken: 'currentColor', naming: { pattern: 'kebab', reserved: [] }, severities: {},
};

describe('bundled starter library', () => {
  it('ships at least 300 unique kebab-case icons with categories and tags', () => {
    expect(STARTER_LIBRARY.length).toBeGreaterThanOrEqual(300);
    expect(new Set(STARTER_LIBRARY.map(entry => entry.name)).size).toBe(STARTER_LIBRARY.length);
    for (const entry of STARTER_LIBRARY) {
      expect(entry.name).toMatch(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
      expect(entry.category).not.toBe('');
      expect(entry.tags).not.toBe('');
    }
    expect(STARTER_LIBRARY.slice(0, 5).map(entry => entry.name)).toEqual(['home', 'search', 'plus', 'check', 'arrow-right']);
  });

  it('imports every icon without diagnostics and passes the stroke and safe-area rules', () => {
    let counter = 0;
    const nextNodeId = (): string => `0198e09b-a810-7000-8000-${(++counter).toString(16).padStart(12, '0')}`;
    const imported = STARTER_LIBRARY.map(entry => {
      const result = canonicalizeSvgAst(parseSvgAst(starterSvg(entry)), {
        iconId: nextNodeId(), provenanceId: nextNodeId(), name: entry.name, nextNodeId });
      expect(result.diagnostics, entry.name).toEqual([]);
      expect(result.icon.nodes.length, entry.name).toBeGreaterThan(0);
      return result.icon;
    });
    const project: ProjectV1 = { schemaVersion: '1.0', id: nextNodeId(), name: 'starters', revision: 0, designSystem,
      tokens: [], components: [], icons: imported, exportProfiles: [], provenance: [] };
    // Starters keep literal colours and freehand curves, so only the stroke and safe-area rules must pass.
    for (const icon of imported) {
      expect(validateIconRules(project, icon).filter(item => item.code.startsWith('rule.stroke') || item.code === SAFE_AREA_RULE), icon.name).toEqual([]);
    }
  });

  it('filters by name, label, tags and category', () => {
    expect(filterStarters(STARTER_LIBRARY, 'home').map(entry => entry.name)).toContain('home');
    expect(filterStarters(STARTER_LIBRARY, 'storm', 'Weather').map(entry => entry.name)).toContain('cloud-lightning');
    expect(starterCategories(STARTER_LIBRARY)).toContain('Arrows');
    expect(filterStarters(STARTER_LIBRARY, '', 'Arrows').every(entry => entry.category === 'Arrows')).toBe(true);
  });
});
