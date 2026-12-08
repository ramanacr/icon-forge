import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { serializeIconSvg } from '../../../packages/export-svg/src/index.js';
import { canonicalizeSvgAst } from '../../../packages/import-svg/src/canonicalize.js';
import { withConversionNotes } from '../../../packages/import-svg/src/conversions.js';
import { ImportError } from '../../../packages/import-svg/src/errors.js';
import { reparseExportedSvg } from '../../../packages/import-svg/src/export-reparse.js';
import { parseSvgAst } from '../../../packages/import-svg/src/safe-ast.js';
import { PaperGeometryEngine } from '../../../packages/geometry-paper/src/index.js';
import type { IconV1, ProjectV1 } from '../../../packages/project-model/src/types.js';
import { generatedRejects, IMPORT_FIXTURE_ROOT, importFixtureSource, REJECT_IMPORT_FIXTURES, VALID_IMPORT_FIXTURES } from './corpus.js';


const geometry = new PaperGeometryEngine();

function importFixture(source: string): ReturnType<typeof canonicalizeSvgAst> {
  let index = 0;
  return withConversionNotes(canonicalizeSvgAst(parseSvgAst(source), { iconId: '0198e09b-a810-7000-8000-000000000001',
    provenanceId: '0198e09b-a810-7000-8000-000000000002', name: 'fixture', geometry,
    nextNodeId: () => `0198e09b-a810-7000-8000-${(0x100 + ++index).toString(16).padStart(12, '0')}` }));
}

function project(icon: IconV1): ProjectV1 {
  return { schemaVersion: '1.0', id: '0198e09b-a810-7000-8000-000000000003', name: 'fixtures', revision: 1,
    designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 0, right: 0, bottom: 0, left: 0 }, style: 'filled',
      stroke: { width: 2, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 0, defaultPaintToken: 'currentColor',
      naming: { pattern: 'kebab', reserved: [] }, severities: {} },
    tokens: [], components: [], provenance: [], exportProfiles: [], icons: [{ ...icon, provenanceIds: [] }] };
}

describe('SVG import fixture corpus (FIXTURE_CORPUS "SVG import/security")', () => {
  it('lists every committed fixture exactly once', () => {
    expect(readdirSync(join(IMPORT_FIXTURE_ROOT, 'valid')).sort()).toEqual(VALID_IMPORT_FIXTURES.map(fixture => fixture.file).sort());
    expect(readdirSync(join(IMPORT_FIXTURE_ROOT, 'reject')).sort()).toEqual(REJECT_IMPORT_FIXTURES.map(fixture => fixture.file).sort());
  });

  it.each(VALID_IMPORT_FIXTURES)('imports $file deterministically and survives export re-import', ({ file, diagnostics }) => {
    const source = importFixtureSource('valid', file);
    const first = importFixture(source);
    expect(first.diagnostics.map(diagnostic => diagnostic.code)).toEqual(diagnostics);
    expect(importFixture(source)).toEqual(first);
    const icon = { ...first.icon, provenanceIds: [] };
    const exported = serializeIconSvg(project(icon), icon, { precision: 3, sizeAttrs: false, paintMode: 'currentColor', metadata: false });
    expect(() => reparseExportedSvg(exported, { iconId: icon.id, name: icon.name, provenanceId: '0198e09b-a810-7000-8000-000000000002' }))
      .not.toThrow();
  });

  it.each(REJECT_IMPORT_FIXTURES)('rejects $file with $error at $line:$column', ({ file, error, line, column }) => {
    let thrown: unknown;
    try { importFixture(importFixtureSource('reject', file)); } catch (reason) { thrown = reason; }
    expect(thrown).toBeInstanceOf(ImportError);
    expect(thrown).toMatchObject({ message: error, line, column });
  });

  it.each(generatedRejects())('rejects generated $name input', ({ source, error }) => {
    expect(() => importFixture(source)).toThrow(error);
  });

  it('flattens simple clip paths into filled path intersections and rejects clips without an engine', () => {
    const simple = importFixture(importFixtureSource('valid', 'clip-simple.svg'));
    expect(simple.diagnostics).toContainEqual(expect.objectContaining({ code: 'import.clip-flattened', severity: 'warning' }));
    expect(simple.icon.nodes).toEqual([expect.objectContaining({ type: 'path', fillRule: 'nonzero', fill: { kind: 'color', value: '#000000' } })]);
    const curved = importFixture(importFixtureSource('valid', 'clip-curved.svg')).icon.nodes;
    // The off-canvas circle and the fully clipped rectangle disappear; the empty clip removes its element.
    expect(curved).toHaveLength(1);
    expect(curved[0]).toMatchObject({ type: 'group', children: [{ type: 'path' }, { type: 'path' }] });
    expect(() => canonicalizeSvgAst(parseSvgAst(importFixtureSource('valid', 'clip-simple.svg')),
      { iconId: 'a', provenanceId: 'b', name: 'n', nextNodeId: () => 'c' })).toThrow('import.clip-unsupported');
  });

  it('flattens gradients to the pinned colours and reports each conversion (ADR-028)', () => {
    const paints = (file: string): unknown[] => {
      const out: unknown[] = [];
      const walk = (nodes: IconV1['nodes']): void => nodes.forEach(node => {
        if (node.type === 'group') walk(node.children);
        else out.push('fill' in node && node.fill?.kind === 'color' ? node.fill.value : 'stroke' in node ? node.stroke?.paint : null);
      });
      walk(importFixture(importFixtureSource('valid', file)).icon.nodes);
      return out;
    };
    // The reference logo: color(srgb-linear .863 .072 .054) → (.956 .468 .082) averages to #F58E4A.
    expect(paints('gradient-linear.svg')).toEqual(['#f58e4a', '#f58e4a']);
    expect(paints('gradient-radial-href.svg')).toEqual(['#aba59ce8', '#aba59ce8']);
    expect(paints('gradient-stroke.svg')).toEqual([{ kind: 'color', value: '#bc0000' }, '#000000']);
    expect(importFixture(importFixtureSource('valid', 'gradient-linear.svg')).diagnostics[0]!.message)
      .toBe('Gradient replaced with flat colour #F58E4A on 2 paths (lines 8, 9): icons use flat colours. The original file is kept in the project.');
  });

  it('maps nested viewports and symbol viewBoxes onto group transforms', () => {
    const nested = importFixture(importFixtureSource('valid', 'nested-svg.svg')).icon.nodes;
    expect(nested[0]).toMatchObject({ type: 'group', transform: [0.5, 0, 0, 0.5, 2, 2] });
    expect(nested[1]).toMatchObject({ type: 'group', transform: [1, 0, 0, 1, 12, 12] });
    // 10×10 viewBox in a 10×8 viewport, xMaxYMid meet: scale 0.8, right-aligned.
    expect(nested[2]).toMatchObject({ type: 'group', transform: [0.8, 0, 0, 0.8, 14, 2],
      children: [{ type: 'group', transform: [1, 0, 0, 1, 5, 5] }] });
    const symbols = importFixture(importFixtureSource('valid', 'symbol-aspect.svg')).icon.nodes;
    expect(symbols.map(node => node.type === 'group' ? node.children[0]?.transform : null)).toEqual([
      [0.6, 0, 0, 0.6, 0, 0], [2.2, 0, 0, 0.6, 0, 0], [1, 0, 0, 1, 0, -7.5]]);
  });
});
