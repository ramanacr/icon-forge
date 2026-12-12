import { describe, expect, it } from 'vitest';
import type { IconV1, ProjectV1 } from '@iconforge/project-model';
import { AutomationSession, TOOLS, detectModelContext, registerWebMcpTools, toCallToolResult, type AutomationHost, type WebMcpTool } from './index.js';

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

function setup(options: { readOnly?: boolean; now?: () => number; actor?: AutomationHost['actor'] } = {}) {
  const saves: ProjectV1[] = [];
  const host: AutomationHost = { actor: options.actor ?? 'mcp', newId, now: options.now ?? (() => 1_700_000_000_000),
    save: async next => { saves.push(structuredClone(next)); } };
  return { session: new AutomationSession(project(), {}, host, options), saves };
}

function mockContext() {
  const tools = new Map<string, WebMcpTool>();
  return { tools, context: { registerTool: (tool: WebMcpTool) => { tools.set(tool.name, tool); },
    unregisterTool: (name: string) => { tools.delete(name); } } };
}
const parse = (result: { content: { text: string }[] }): any => JSON.parse(result.content[0]!.text);

describe('WebMCP adapter (S-10)', () => {
  it('is a no-op when the flag is off or the API is absent', () => {
    const { session } = setup({ actor: 'webmcp' });
    const { context, tools } = mockContext();
    expect(registerWebMcpTools(session, { enabled: false, scope: { document: { modelContext: context } } }).status).toBe('disabled');
    expect(tools.size).toBe(0);
    expect(registerWebMcpTools(session, { enabled: true, scope: {} }).status).toBe('unavailable');
    expect(registerWebMcpTools(session, { enabled: true, scope: { navigator: {}, document: { modelContext: {} } } }).status).toBe('unavailable');
    const throwing = { get modelContext(): never { throw new Error('blocked'); } };
    expect(detectModelContext({ document: throwing, navigator: throwing })).toBeNull();
  });

  it('prefers document.modelContext, falls back to navigator, and unregisters', () => {
    const { session } = setup({ actor: 'webmcp' });
    const a = mockContext();
    const b = mockContext();
    const doc = registerWebMcpTools(session, { enabled: true, scope: { document: { modelContext: a.context }, navigator: { modelContext: b.context } } });
    expect(doc).toMatchObject({ status: 'registered', api: 'document' });
    // trace_image and compile_framework_packages need host capabilities the WebMCP backend lacks, so they are not registered.
    expect([...a.tools.keys()]).toEqual(TOOLS.filter(tool => tool.needs === undefined).map(tool => tool.name));
    expect(b.tools.size).toBe(0);
    doc.unregister();
    expect(a.tools.size).toBe(0);
    const provided: WebMcpTool[][] = [];
    const nav = registerWebMcpTools(session, { enabled: true, scope: { navigator: { modelContext: {
      provideContext: ({ tools }: { tools: WebMcpTool[] }) => { provided.push(tools); }, clearContext: () => { provided.length = 0; } } } } });
    expect(nav).toMatchObject({ status: 'registered', api: 'navigator' });
    expect(provided[0]!.map(tool => tool.name)).toHaveLength(TOOLS.filter(tool => tool.needs === undefined).length);
    nav.unregister();
    expect(provided).toHaveLength(0);
  });

  it('returns exactly the MCP adapter results, read-only and mutating', async () => {
    const mcp = setup({ actor: 'mcp' }).session;
    const web = setup({ actor: 'webmcp' }).session;
    const { context, tools } = mockContext();
    registerWebMcpTools(web, { enabled: true, scope: { document: { modelContext: context } } });
    for (const [name, args] of [['project_summary', {}], ['list_icons', { tag: 'ui' }], ['validate_project', {}],
      ['get_icon', { iconId: id(10) }], ['list_icons', { bogus: 1 }], ['compile_profile', { profileName: 'web-svg' }]] as const) {
      expect(await tools.get(name)!.execute(args)).toEqual(toCallToolResult(await mcp.callTool(name, args)));
    }
    counter = 0;
    const shape = { name: 'arrow', shapes: [{ type: 'line', x1: 4, y1: 4, x2: 20, y2: 20 }] };
    const viaMcp = toCallToolResult(await mcp.callTool('create_icon_from_primitives', shape));
    counter = 0;
    expect(await tools.get('create_icon_from_primitives')!.execute(shape)).toEqual(viaMcp);
    expect(web.project.icons.map(icon => icon.name)).toEqual(mcp.project.icons.map(icon => icon.name));
  });

  it('applies the confirmation policy to the webmcp actor', async () => {
    const { session, saves } = setup({ actor: 'webmcp' });
    const { context, tools } = mockContext();
    registerWebMcpTools(session, { enabled: true, scope: { document: { modelContext: context } } });
    const args = { iconIds: [id(20)], changes: ['setStrokePolicy'] };
    const refused = await tools.get('apply_set_style')!.execute(args);
    expect(refused.isError).toBe(true);
    expect(parse(refused).error.code).toBe('confirmation.required');
    const preview = parse(await tools.get('apply_set_style')!.execute({ ...args, dryRun: true }));
    expect(preview.status).toBe('dry-run');
    expect(saves).toHaveLength(0);
    const applied = parse(await tools.get('apply_set_style')!.execute({ ...args, confirmsDryRun: preview.confirmation.confirmsDryRun }));
    expect(applied.status).toBe('applied');
    expect(saves).toHaveLength(1);
  });

  it('honours a live read-only predicate and a custom backend', async () => {
    let writable = false;
    const project0 = project();
    const dispatched: string[] = [];
    const session = new AutomationSession({ backend: { get project() { return project0; }, get revision() { return project0.revision; },
      dispatch: async envelope => { dispatched.push(`${envelope.actor.kind}:${envelope.type}`);
        return { commandId: envelope.commandId, status: 'applied', revision: 2, changedIds: [], diagnostics: [],
          patchSummary: { added: 1, updated: 0, removed: 0, iconsAffected: [] } }; } } },
    {}, { actor: 'webmcp', newId, now: () => 0 }, { readOnly: () => !writable });
    expect(session.listTools().some(tool => tool.mutating)).toBe(false);
    expect(session.listRegistrableTools()).toHaveLength(TOOLS.filter(tool => tool.needs === undefined).length);
    expect((await session.callTool('create_icon_from_primitives', { name: 'x', shapes: [{ type: 'line', x1: 0, y1: 0, x2: 1, y2: 1 }] })).isError).toBe(true);
    writable = true;
    expect((await session.callTool('create_icon_from_primitives', { name: 'x', shapes: [{ type: 'line', x1: 0, y1: 0, x2: 1, y2: 1 }] })).isError).toBe(false);
    expect(dispatched).toEqual(['webmcp:icon.add']);
  });
});
