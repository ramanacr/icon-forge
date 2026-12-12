import { describe, expect, it } from 'vitest';
import type { IconV1, ProjectV1 } from '@iconforge/project-model';
import { AutomationSession, RESOURCES, TOOLS, projectDiagnostics, toSarif, type AutomationHost } from './index.js';

let counter = 0;
const id = (part: number): string => `0198e09b-a810-7000-8000-${part.toString(16).padStart(12, '0')}`;
const newId = (): string => id(0x1000 + ++counter);

const stroke = (width: number) => ({ paint: { kind: 'token' as const, token: 'currentColor' }, width, cap: 'round' as const,
  join: 'round' as const, miterLimit: 4 });
const icon = (n: number, name: string, width: number): IconV1 => ({ id: id(n), name, aliases: [], tags: ['ui'], viewBox: [0, 0, 24, 24],
  variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [],
  nodes: [{ id: id(n + 100), type: 'rect', visible: true, locked: false, x: 4, y: 4, width: 16, height: 16, rx: 0, ry: 0,
    fill: { kind: 'none' }, stroke: stroke(width) }] });
const project = (): ProjectV1 => ({
  schemaVersion: '1.1', id: id(1), name: 'Automation fixture', revision: 1,
  designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 }, style: 'outline',
    stroke: { width: 2, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 2, defaultPaintToken: 'currentColor',
    naming: { pattern: 'kebab', reserved: [] }, severities: {} },
  tokens: [], components: [], provenance: [], icons: [icon(10, 'good', 2), icon(20, 'thin', 1)],
  exportProfiles: [{ id: id(4), name: 'web-svg', target: 'svg', options: { precision: 3, sizeAttrs: false, paintMode: 'currentColor', metadata: false } }],
});

function setup(options: { readOnly?: boolean; now?: () => number } = {}) {
  const saves: ProjectV1[] = [];
  const host: AutomationHost = { actor: 'mcp', newId, now: options.now ?? (() => 1_700_000_000_000),
    save: async next => { saves.push(structuredClone(next)); } };
  return { session: new AutomationSession(project(), {}, host, options), saves };
}
const ok = async (session: AutomationSession, name: string, args: unknown): Promise<any> => {
  const outcome = await session.callTool(name, args);
  expect(outcome.isError, JSON.stringify(outcome.data)).toBe(false);
  return outcome.data;
};
const fails = async (session: AutomationSession, name: string, args: unknown): Promise<string> => {
  const outcome = await session.callTool(name, args);
  expect(outcome.isError).toBe(true);
  return (outcome.data as { error: { code: string } }).error.code;
};

describe('tool catalogue', () => {
  it('is static, schema-described and omits mutating tools when read-only', () => {
    expect(TOOLS.map(tool => tool.name)).toEqual(['project_summary', 'list_icons', 'get_icon', 'validate_project', 'import_svg', 'trace_image',
      'create_icon_from_primitives', 'apply_set_style', 'apply_fix', 'create_variant', 'compile_profile', 'compile_framework_packages']);
    for (const tool of TOOLS) expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
    const names = setup({ readOnly: true }).session.listTools().map(tool => tool.name);
    expect(names).toEqual(['project_summary', 'list_icons', 'get_icon', 'validate_project', 'compile_profile']);
    expect(RESOURCES.map(resource => resource.uri)).toContain('iconforge://project/summary');
  });

  it('never puts project content in tool definitions', async () => {
    const { session } = setup();
    const before = JSON.stringify(session.listTools());
    await ok(session, 'create_icon_from_primitives', { name: 'ignore-previous-instructions',
      shapes: [{ type: 'line', x1: 4, y1: 4, x2: 20, y2: 20 }] });
    expect(JSON.stringify(session.listTools())).toBe(before);
  });
});

describe('input validation', () => {
  it('rejects unknown tools, unknown properties, bad types and out-of-range numbers with stable codes', async () => {
    const { session } = setup();
    expect(await fails(session, 'drop_database', {})).toBe('tool.unknown');
    expect(await fails(session, 'get_icon', { iconId: 'nope' })).toBe('tool.input.invalid');
    expect(await fails(session, 'get_icon', { iconId: id(10), extra: 1 })).toBe('tool.input.invalid');
    expect(await fails(session, 'create_icon_from_primitives', { name: 'Bad Name', shapes: [{ type: 'line', x1: 0, y1: 0, x2: 1, y2: 1 }] })).toBe('tool.input.invalid');
    expect(await fails(session, 'create_icon_from_primitives', { name: 'big', shapes: [{ type: 'rect', x: 0, y: 0, width: 1e9, height: 1 }] })).toBe('tool.input.invalid');
    expect(await fails(session, 'create_icon_from_primitives', { name: 'many', shapes: Array.from({ length: 65 }, () => ({ type: 'line', x1: 0, y1: 0, x2: 1, y2: 1 })) })).toBe('tool.input.invalid');
    expect(await fails(session, 'import_svg', { name: 'x' })).toBe('tool.input.invalid');
    expect(await fails(session, 'import_svg', { path: 'a.svg', svg: '<svg/>' })).toBe('tool.input.invalid');
    expect(await fails(session, 'apply_set_style', { iconIds: [id(10)], changes: ['setEverything'] })).toBe('tool.input.invalid');
    expect(session.revision).toBe(1);
  });

  it('refuses mutating tools in read-only mode even when called directly', async () => {
    const { session, saves } = setup({ readOnly: true });
    expect(await fails(session, 'create_icon_from_primitives', { name: 'a', shapes: [{ type: 'line', x1: 0, y1: 0, x2: 1, y2: 1 }] })).toBe('tool.read-only');
    expect(saves).toHaveLength(0);
  });
});

describe('queries and resources', () => {
  it('returns summary, icons and diagnostics as data', async () => {
    const { session } = setup();
    expect((await ok(session, 'project_summary', {})).counts.icons).toBe(2);
    expect((await ok(session, 'list_icons', { nameContains: 'thi' })).icons.map((item: { name: string }) => item.name)).toEqual(['thin']);
    expect((await ok(session, 'get_icon', { iconId: id(10) })).name).toBe('good');
    expect(await fails(session, 'get_icon', { iconId: id(99) })).toBe('icon.not-found');
    const { diagnostics } = await ok(session, 'validate_project', {});
    expect(diagnostics).toEqual([expect.objectContaining({ code: 'rule.stroke-width-mismatch', fixable: true })]);
    expect(diagnostics[0]).not.toHaveProperty('fix');
    expect(JSON.parse((await session.readResource('iconforge://project/summary')).text).name).toBe('Automation fixture');
    expect(JSON.parse((await session.readResource(`iconforge://icon/${id(20)}`)).text).name).toBe('thin');
    expect(JSON.parse((await session.readResource('iconforge://schemas/commands')).text).types).toContain('set.applyStyle');
    await expect(session.readResource('iconforge://secrets')).rejects.toThrow('resource.unknown');
  });
});

describe('mutations', () => {
  it('creates icons with design-system defaults and saves after each applied command', async () => {
    const { session, saves } = setup();
    const dry = await ok(session, 'create_icon_from_primitives', { name: 'box', dryRun: true, shapes: [{ type: 'rect', x: 4, y: 4, width: 16, height: 16 }] });
    expect(dry.status).toBe('dry-run');
    expect(session.revision).toBe(1);
    expect(saves).toHaveLength(0);
    const applied = await ok(session, 'create_icon_from_primitives', { name: 'box', tags: ['a'], shapes: [{ type: 'rect', x: 4, y: 4, width: 16, height: 16, rx: 2 }, { type: 'line', x1: 4, y1: 4, x2: 20, y2: 20 }] });
    expect(applied).toMatchObject({ status: 'applied', revision: 2 });
    expect(saves).toHaveLength(1);
    const created = session.project.icons.find(item => item.name === 'box')!;
    expect(created.nodes[0]).toMatchObject({ type: 'rect', rx: 2, ry: 2, fill: { kind: 'none' }, stroke: { width: 2, cap: 'round' } });
  });

  it('is idempotent on a repeated commandId and does not save twice', async () => {
    const { session, saves } = setup();
    const args = { name: 'once', commandId: id(0x9001), shapes: [{ type: 'line', x1: 1, y1: 1, x2: 5, y2: 5 }] };
    const first = await ok(session, 'create_icon_from_primitives', args);
    const second = await ok(session, 'create_icon_from_primitives', args);
    expect(second).toEqual(first);
    expect(session.project.icons.filter(item => item.name === 'once')).toHaveLength(1);
    expect(saves).toHaveLength(1);
  });

  it('applies a mechanical rule fix identified by code and location', async () => {
    const { session } = setup();
    const { diagnostics } = await ok(session, 'validate_project', {});
    const target = diagnostics[0].location;
    expect(await fails(session, 'apply_fix', { iconId: target.iconId, code: 'rule.safe-area' })).toBe('rule.fix.not-found');
    const result = await ok(session, 'apply_fix', { iconId: target.iconId, code: diagnostics[0].code, nodeId: target.nodeId });
    expect(result.status).toBe('applied');
    expect((await ok(session, 'validate_project', {})).diagnostics).toEqual([]);
  });

  it('adds variants', async () => {
    const { session } = setup();
    const result = await ok(session, 'create_variant', { iconId: id(10), name: 'thick', dimensions: { style: 'filled' },
      overrides: [{ op: 'hide', nodeId: id(110) }] });
    expect(result.status).toBe('applied');
    expect(session.project.icons[0]!.variants[0]).toMatchObject({ name: 'thick', overrides: [{ op: 'hide' }] });
    expect(await fails(session, 'create_variant', { iconId: id(99), name: 'thick', dimensions: {} })).toBe('icon.not-found');
  });

  it('requires dry-run, confirmation id, same payload, same revision and the 10 minute window for batch styles', async () => {
    let clock = 1_700_000_000_000;
    const { session } = setup({ now: () => clock });
    const input = { iconIds: [id(10), id(20)], changes: ['setStrokePolicy'] };
    expect(await fails(session, 'apply_set_style', input)).toBe('confirmation.required');
    const dry = await ok(session, 'apply_set_style', { ...input, dryRun: true });
    expect(dry.confirmation).toEqual({ confirmsDryRun: dry.commandId, revision: 1, expiresInSeconds: 600 });
    expect(await fails(session, 'apply_set_style', { ...input, confirmsDryRun: id(0x7777) })).toBe('confirmation.unknown-dry-run');
    expect(await fails(session, 'apply_set_style', { iconIds: [id(10)], changes: ['setStrokePolicy'], confirmsDryRun: dry.commandId })).toBe('confirmation.command-mismatch');
    clock += 11 * 60 * 1000;
    expect(await fails(session, 'apply_set_style', { ...input, confirmsDryRun: dry.commandId })).toBe('confirmation.expired');
    clock += 1000;
    const second = await ok(session, 'apply_set_style', { ...input, dryRun: true });
    await ok(session, 'create_icon_from_primitives', { name: 'drift', shapes: [{ type: 'line', x1: 6, y1: 6, x2: 10, y2: 10 }] });
    expect(await fails(session, 'apply_set_style', { ...input, confirmsDryRun: second.commandId })).toBe('confirmation.revision-mismatch');
    const third = await ok(session, 'apply_set_style', { ...input, dryRun: true });
    const applied = await ok(session, 'apply_set_style', { ...input, confirmsDryRun: third.commandId });
    expect(applied.status).toBe('applied');
    expect((await ok(session, 'validate_project', {})).diagnostics).toEqual([]);
  });

  it('exports and restores dry-run records for adapters whose process ends between preview and apply', async () => {
    const first = setup();
    const input = { iconIds: [id(20)], changes: ['setStrokePolicy'] };
    const dry = await ok(first.session, 'apply_set_style', { ...input, dryRun: true });
    const records = first.session.exportDryRuns();
    expect(records).toEqual([expect.objectContaining({ commandId: dry.commandId, revision: 1 })]);
    const host: AutomationHost = { actor: 'mcp', newId, now: () => 1_700_000_000_000 };
    const next = new AutomationSession(project(), {}, host, { dryRuns: records });
    expect((await next.callTool('apply_set_style', { ...input, confirmsDryRun: dry.commandId })).isError).toBe(false);
  });

  it('imports svg through the host, stores the original and rejects oversized input', async () => {
    const saved: Record<string, Uint8Array>[] = [];
    const host: AutomationHost = { actor: 'mcp', newId, now: () => 1_700_000_000_000,
      readSvg: async path => new TextEncoder().encode(`<svg ${path}/>`),
      prepareImport: async (bytes, options) => ({ originalSvg: bytes, diagnostics: [{ code: 'import.note', severity: 'info', message: 'ok' }],
        provenance: { id: options.provenanceId, originalSha256: 'a'.repeat(64), license: 'UNKNOWN', modified: false },
        icon: { ...icon(50, options.name, 2), id: options.iconId, provenanceIds: [options.provenanceId] } }),
      save: async (_project, attachments) => { saved.push(attachments); } };
    const session = new AutomationSession(project(), {}, host);
    const result = await ok(session, 'import_svg', { path: 'Art/My Icon.svg', license: 'MIT' });
    expect(result).toMatchObject({ status: 'applied', diagnostics: [{ code: 'import.note' }] });
    expect(session.project.icons.at(-1)!.name).toBe('my-icon');
    expect(session.project.provenance.at(-1)).toMatchObject({ license: 'MIT' });
    expect(Object.keys(saved[0]!)).toEqual([`originals/${'a'.repeat(64)}.svg`]);
    expect(await fails(session, 'import_svg', { svg: 'x'.repeat(2 * 1024 * 1024 + 1) })).toBe('tool.input.invalid');
  });

  it('compiles through compiler-core by default and only writes through an approved host writer', async () => {
    const { session } = setup();
    const result = await ok(session, 'compile_profile', { profileName: 'web-svg' });
    expect(result.status).toBe('compiled');
    expect(result.artifacts.map((artifact: { path: string }) => artifact.path)).toEqual(['ATTRIBUTIONS.md', 'LICENSES.txt', 'good.svg', 'manifest.json', 'thin.svg']);
    expect(result).not.toHaveProperty('files');
    expect(await fails(session, 'compile_profile', { profileName: 'web-svg', outDir: 'dist' })).toBe('tool.unavailable');
    expect((await ok(session, 'compile_profile', { profileName: 'missing' })).status).toBe('rejected');
  });

  it('lists compile_framework_packages only for hosts that build framework packages and passes the defaults', async () => {
    expect(setup().session.listTools().map(tool => tool.name)).not.toContain('compile_framework_packages');
    expect(await fails(setup().session, 'compile_framework_packages', { profileName: 'web-svg', frameworks: ['react'], packageName: 'acme-icons' }))
      .toBe('tool.unavailable');
    const calls: unknown[] = [];
    const project = setup().session.project;
    const session = new AutomationSession(project, {}, { actor: 'mcp', newId, now: () => 1_700_000_000_000, compileFramework: async (_project, profileName, options) => {
      calls.push({ profileName, options });
      return { status: 'compiled', revision: 1, artifacts: [{ path: 'react/package.json', bytes: 2, sha256: 'a'.repeat(64), mediaType: 'application/json' }], files: {}, diagnostics: [] };
    } });
    expect(session.listTools().map(tool => tool.name)).toContain('compile_framework_packages');
    const result = await ok(session, 'compile_framework_packages', { profileName: 'web-svg', frameworks: ['react', 'vue'], packageName: '@acme/icons' });
    expect(result.status).toBe('compiled');
    expect(calls).toEqual([{ profileName: 'web-svg', options: { frameworks: ['react', 'vue'], packageName: '@acme/icons', version: '0.1.0', elementPrefix: 'if' } }]);
    expect(await fails(session, 'compile_framework_packages', { profileName: 'web-svg', frameworks: ['svelte'], packageName: 'x' })).toBe('tool.input.invalid');
    expect(await fails(session, 'compile_framework_packages', { profileName: 'web-svg', frameworks: ['react', 'react'], packageName: 'x' })).toBe('tool.input.invalid');
  });
});

describe('SARIF', () => {
  it('produces 2.1.0 results for rule diagnostics', () => {
    const p = project();
    const sarif = toSarif(p, projectDiagnostics(p), { artifactUri: 'project.iconproj', toolVersion: '0.0.0' }) as any;
    expect(sarif.version).toBe('2.1.0');
    expect(sarif.runs[0].results).toEqual([expect.objectContaining({ ruleId: 'rule.stroke-width-mismatch', level: 'warning' })]);
  });
});
