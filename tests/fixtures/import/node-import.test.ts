import { describe, expect, it } from 'vitest';
import { serializeIconSvg } from '../../../packages/export-svg/src/index.js';
import { PaperGeometryEngine } from '../../../packages/geometry-paper/src/index.js';
import type { IconV1, ProjectV1, SceneNodeV1 } from '../../../packages/project-model/src/types.js';
import { importFixtureSource, REJECT_IMPORT_FIXTURES, VALID_IMPORT_FIXTURES } from './corpus.js';
import { canonicalizeSvgAst } from '../../../packages/import-svg/src/canonicalize.js';
import { prepareSvgImport, prepareSvgImportSync } from '../../../packages/import-svg/src/node.js';
import { parseSvgAst } from '../../../packages/import-svg/src/safe-ast.js';

// WU-33 follow-up: Node adapters (CLI, MCP) flatten clip paths through the same Paper.js engine the browser worker loads.
const IDS = { iconId: '0198e09b-a810-7000-8000-000000000001', provenanceId: '0198e09b-a810-7000-8000-000000000002', name: 'fixture' };
const ids = (): (() => string) => { let n = 0; return () => `0198e09b-a810-7000-8000-${(0x100 + ++n).toString(16).padStart(12, '0')}`; };
const bytes = (source: string): Uint8Array => new TextEncoder().encode(source);

function exportSvg(icon: IconV1): string {
  const plain = { ...icon, provenanceIds: [] };
  const project: ProjectV1 = { schemaVersion: '1.1', id: '0198e09b-a810-7000-8000-000000000003', name: 'fixtures', revision: 1,
    designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 0, right: 0, bottom: 0, left: 0 }, style: 'filled',
      stroke: { width: 2, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 0, defaultPaintToken: 'currentColor',
      naming: { pattern: 'kebab', reserved: [] }, severities: {} },
    tokens: [], components: [], provenance: [], exportProfiles: [], icons: [plain] };
  return serializeIconSvg(project, plain, { precision: 3, sizeAttrs: false, paintMode: 'currentColor', metadata: false });
}

describe('Node SVG import with clip flattening', () => {
  const clipFixtures = VALID_IMPORT_FIXTURES.filter(fixture => fixture.file.startsWith('clip-'));
  it('has clip fixtures', () => expect(clipFixtures.length).toBeGreaterThanOrEqual(4));

  it.each(clipFixtures)('$file: byte-identical canonical icon and exported SVG vs the shared engine path', async ({ file, diagnostics }) => {
    const source = importFixtureSource('valid', file);
    const prepared = await prepareSvgImport(bytes(source), { ...IDS, nextNodeId: ids() });
    const expected = canonicalizeSvgAst(parseSvgAst(source), { ...IDS, geometry: new PaperGeometryEngine(), nextNodeId: ids() });
    expect(prepared.diagnostics.map(diagnostic => diagnostic.code)).toEqual(diagnostics);
    expect(JSON.stringify(prepared.icon)).toBe(JSON.stringify(expected.icon));
    expect(exportSvg(prepared.icon)).toBe(exportSvg(expected.icon));
    expect(prepared.provenance.originalSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each(REJECT_IMPORT_FIXTURES.filter(fixture => fixture.file.startsWith('clip-')))('$file rejects with $error', async ({ file, error }) => {
    await expect(prepareSvgImport(bytes(importFixtureSource('reject', file)), IDS)).rejects.toMatchObject({ message: error });
  });

  it('keeps the synchronous variant engine-free', () => {
    expect(() => prepareSvgImportSync(bytes(importFixtureSource('valid', 'clip-simple.svg')), IDS)).toThrow('import.clip-unsupported');
  });

  it('does not load the engine for clip-free SVG', async () => {
    const prepared = await prepareSvgImport(bytes(importFixtureSource('valid', VALID_IMPORT_FIXTURES.find(f => !f.file.startsWith('clip-'))!.file)), IDS);
    expect(prepared.icon.nodes.length).toBeGreaterThan(0);
    const walk = (node: SceneNodeV1): number => 1 + (node.type === 'group' ? node.children.reduce((sum, child) => sum + walk(child), 0) : 0);
    expect(prepared.icon.nodes.reduce((sum, node) => sum + walk(node), 0)).toBeGreaterThan(0);
  });
});
