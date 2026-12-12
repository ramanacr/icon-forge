import { ProjectDispatcher, type CommandResult, type DryRunRecord } from '@iconforge/application';
import { runQuery, type CompileRunResultV1, type DiagnosticV1, type QueryResultMap, type QueryV1 } from '@iconforge/application/queries';
import type { CommandEnvelopeV1, ImportDiagnosticV1 } from '@iconforge/commands';
import { evaluateIconRules } from '@iconforge/rules';
import { nameTracedLayers, type IconV1, type PaintV1, type ProjectV1, type ProvenanceRecordV1, type SceneNodeV1, type StrokeV1, type TracedFromV1, type VariantV1 } from '@iconforge/project-model';
import { RESOURCES, RESOURCE_TEMPLATES, TOOLS, type ToolDefinition } from './tools.js';
import * as compiledValidators from './tools.validator.mjs';

/** ADR-028: one conversion the importer made (gradient flattened, render-neutral attribute dropped); names and positions only. */
export interface ImportConversionReport {
  code: string;
  element: string;
  attribute: string;
  line?: number;
  column?: number;
  from?: string;
  to?: string;
}

export interface PreparedImport {
  icon: IconV1;
  provenance: ProvenanceRecordV1;
  diagnostics: ImportDiagnosticV1[];
  /** Every conversion behind the collapsed conversion notes in `diagnostics`; returned with the import outcome. */
  conversions?: ImportConversionReport[];
  originalSvg: Uint8Array;
}

/**
 * Everything an adapter must supply: IDs, clock, filesystem and the heavy compilers. The session itself performs no I/O
 * (ADR-018, AC principle 3), so the same session backs the CLI, MCP and the WebMCP adapter.
 */
/** The options `compile_framework_packages` passes to the host (the export-framework package validates them). */
export interface FrameworkPackageRequest {
  frameworks: ('react' | 'vue' | 'angular' | 'web-component')[];
  packageName: string;
  version: string;
  elementPrefix: string;
}

export interface AutomationHost {
  actor: 'cli' | 'mcp' | 'webmcp';
  newId(): string;
  now(): number;
  /** `fit` is the project canvas the imported art is scaled and centred onto (set grid and safe area). */
  prepareImport?(bytes: Uint8Array, options: { iconId: string; provenanceId: string; name: string;
    fit: { width: number; height: number; safeArea: { top: number; right: number; bottom: number; left: number } };
    /** ADR-028: reject gradients and render-neutral attributes instead of converting them. */
    strict?: boolean }): Promise<PreparedImport>;
  /**
   * ADR-030: decode one bitmap read inside the approved directory, trace it and return the SVG text for the import pipeline together
   * with the `tracedFrom` record. Absent in hosts that cannot decode (the browser's WebMCP adapter), which then do not list `trace_image`.
   */
  traceImage?(path: string, options: TraceImageOptions): Promise<{ svg: Uint8Array; tracedFrom: TracedFromV1; fileName: string }>;
  /** Read an SVG inside the host's approved directory; the host enforces the sandbox. */
  readSvg?(path: string): Promise<Uint8Array>;
  /** Compile any target; defaults to the compiler-core query (svg and sprite). */
  compile?(project: ProjectV1, profileName: string): Promise<CompileRunResultV1>;
  /** Generate framework packages from an SVG profile. Hosts without it do not list `compile_framework_packages`. */
  compileFramework?(project: ProjectV1, profileName: string, options: FrameworkPackageRequest): Promise<CompileRunResultV1>;
  /** Write artifacts below the approved directory and return the directory written; the host enforces the sandbox. */
  writeArtifacts?(dir: string, files: Record<string, Uint8Array>): Promise<string>;
  /** Called after every applied command with the full new state; must be atomic. */
  save?(project: ProjectV1, attachments: Record<string, Uint8Array>): Promise<void>;
}

/**
 * Where commands land. The default backend owns a `ProjectDispatcher` and calls `host.save`; the browser supplies one
 * backed by its open workspace so WebMCP edits are journalled and undoable exactly like UI edits.
 */
export interface SessionBackend {
  readonly project: ProjectV1;
  readonly revision: number;
  dispatch(envelope: CommandEnvelopeV1, attachments: Record<string, Uint8Array>): Promise<CommandResult>;
}

class DispatcherBackend implements SessionBackend {
  readonly dispatcher: ProjectDispatcher;
  private readonly attachments: Record<string, Uint8Array>;
  constructor(project: ProjectV1, attachments: Record<string, Uint8Array>, private readonly host: AutomationHost,
    dryRuns?: readonly DryRunRecord[]) {
    this.dispatcher = new ProjectDispatcher(project, undefined, { now: () => host.now() });
    if (dryRuns) this.dispatcher.restoreDryRuns(dryRuns);
    this.attachments = { ...attachments };
  }
  get project(): ProjectV1 { return this.dispatcher.project!; }
  get revision(): number { return this.dispatcher.revision; }
  async dispatch(envelope: CommandEnvelopeV1, attachments: Record<string, Uint8Array>): Promise<CommandResult> {
    const before = this.dispatcher.revision;
    const result = this.dispatcher.dispatch(envelope);
    if (result.status === 'applied' && this.dispatcher.revision !== before) {
      Object.assign(this.attachments, attachments);
      await this.host.save?.(this.project, this.attachments);
    }
    return result;
  }
}

/** MCP `tools/call` result shape, shared by the stdio MCP server and the WebMCP adapter so both return identical results. */
export function toCallToolResult(outcome: ToolOutcome): { isError: boolean; content: { type: 'text'; text: string }[];
  structuredContent: Record<string, unknown> } {
  return { isError: outcome.isError, content: [{ type: 'text', text: JSON.stringify(outcome.data) }],
    structuredContent: outcome.data as Record<string, unknown> };
}

export interface ToolOutcome { isError: boolean; data: unknown }
export interface ResourceContents { uri: string; mimeType: 'application/json'; text: string }

export interface MutationOutcome {
  commandId: string;
  status: CommandResult['status'];
  revision: number;
  changedIds: string[];
  patchSummary: CommandResult['patchSummary'];
  diagnostics: CommandResult['diagnostics'];
  /** Present on a dry run: what the apply call must reference. */
  confirmation?: { confirmsDryRun: string; revision: number; expiresInSeconds: number };
  /** import_svg only: the individual conversions behind the conversion notes in `diagnostics` (ADR-028). */
  conversions?: ImportConversionReport[];
}

export interface TraceImageOptions {
  threshold?: number | 'otsu'; invert?: boolean; smoothness?: number; removeSpecks?: number; simplify?: number;
  smoothUpscale?: boolean; grid?: 16 | 24 | 32;
  /** Colour mode (ADR-030, T3): any of these three switches it on. `colors` is 2..8 or `'auto'` (default). */
  colors?: number | 'auto'; layering?: 'stacked' | 'cutout'; keepBackground?: boolean;
}

export interface FixableDiagnostic extends Omit<DiagnosticV1, 'fix'> { fixable: boolean }

const MAX_SVG_BYTES = 2 * 1024 * 1024;
const CODE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

class ToolError extends Error {
  constructor(readonly code: string, message = code, readonly issues?: unknown) { super(message); }
}

/** Stable machine code for a thrown error: its own `code`, a code-shaped message, or a generic one. */
export function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && CODE.test(code)) return code;
  if (error instanceof Error) {
    const head = error.message.split(':')[0]!.trim();
    if (CODE.test(head) && head.includes('.')) return head;
    return error instanceof SyntaxError ? 'input.invalid' : error instanceof TypeError ? 'command.rejected' : 'internal.error';
  }
  return 'internal.error';
}

type Validator = (typeof compiledValidators)['projectSummary'];
/** Precompiled at build time (generate-validators.mjs, checked by `schema:check`): no runtime schema compilation, CSP-safe. */
const validators = new Map<string, Validator>(TOOLS.map(tool => [tool.name,
  compiledValidators[tool.name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()) as keyof typeof compiledValidators]]));

function validateInput(name: string, args: unknown): Record<string, unknown> {
  const validate = validators.get(name)!;
  const input = args === undefined ? {} : args;
  if (!validate(input)) {
    const issues = (validate.errors ?? []).slice(0, 5).map(issue => ({ path: issue.instancePath || '/', message: issue.message ?? 'invalid' }));
    throw new ToolError('tool.input.invalid', `Invalid input: ${issues.map(issue => `${issue.path} ${issue.message}`).join('; ')}`, issues);
  }
  return input as Record<string, unknown>;
}

function slugify(value: string): string {
  return value.replace(/\.svg$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64) || 'imported-icon';
}

function uniqueName(project: ProjectV1, base: string): string {
  let name = base;
  let suffix = 2;
  while (project.icons.some(icon => icon.name === name)) {
    const tail = `-${suffix++}`;
    name = `${base.slice(0, 64 - tail.length)}${tail}`;
  }
  return name;
}

/** Deterministic diagnostics with a `fixable` flag in place of the (ID-minting) fix envelope. */
export function projectDiagnostics(project: ProjectV1, iconIds?: string[]): FixableDiagnostic[] {
  let counter = 0;
  const context = { newId: () => `00000000-0000-7000-8000-${(++counter).toString(16).padStart(12, '0')}`,
    issuedAt: '1970-01-01T00:00:00.000Z', actor: { kind: 'cli' as const } };
  const query: Extract<QueryV1, { type: 'rule.validate' }> = iconIds ? { type: 'rule.validate', params: { iconIds } } : { type: 'rule.validate' };
  return runQuery(project, query, context).map(({ fix, ...rest }) => ({ ...rest, fixable: fix !== undefined }));
}

export class AutomationSession {
  private readonly backend: SessionBackend;
  private readonly readOnlyFlag: boolean | (() => boolean);

  constructor(project: ProjectV1 | { backend: SessionBackend }, attachments: Record<string, Uint8Array>, private readonly host: AutomationHost,
    options: { readOnly?: boolean | (() => boolean); dryRuns?: readonly DryRunRecord[] } = {}) {
    this.backend = 'backend' in project ? project.backend : new DispatcherBackend(project, attachments, host, options.dryRuns);
    this.readOnlyFlag = options.readOnly ?? false;
  }

  get readOnly(): boolean { return typeof this.readOnlyFlag === 'function' ? this.readOnlyFlag() : this.readOnlyFlag; }
  get project(): ProjectV1 { return this.backend.project; }
  get revision(): number { return this.backend.revision; }
  exportDryRuns(): DryRunRecord[] {
    return this.backend instanceof DispatcherBackend ? this.backend.dispatcher.exportDryRuns() : [];
  }

  private supported(tool: ToolDefinition): boolean {
    if (tool.needs === 'trace') return this.host.traceImage !== undefined;
    if (tool.needs === 'framework') return this.host.compileFramework !== undefined;
    return true;
  }
  listTools(): ToolDefinition[] { return TOOLS.filter(tool => this.supported(tool) && (!this.readOnly || !tool.mutating)); }
  /**
   * Tools a long-lived adapter (WebMCP) registers once: with a live read-only predicate the writable state can change
   * after registration, so every tool is registered and a mutating call made while read-only fails `tool.read-only`.
   */
  listRegistrableTools(): ToolDefinition[] { return typeof this.readOnlyFlag === 'function' ? TOOLS.filter(tool => this.supported(tool)) : this.listTools(); }

  query<T extends QueryV1['type']>(query: Extract<QueryV1, { type: T }>): QueryResultMap[T] {
    return runQuery(this.project, query);
  }

  async callTool(name: string, args: unknown): Promise<ToolOutcome> {
    try {
      const tool = TOOLS.find(candidate => candidate.name === name);
      if (!tool) throw new ToolError('tool.unknown', `Unknown tool "${name.slice(0, 64)}"`);
      if (tool.mutating && this.readOnly) throw new ToolError('tool.read-only', typeof this.readOnlyFlag === 'function' ? 'The project is read-only here' : 'The server runs with --read-only');
      const input = validateInput(name, args);
      return { isError: false, data: await this.run(name, input) };
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 500) : 'Internal error';
      return { isError: true, data: { error: { code: errorCode(error), message,
        ...(error instanceof ToolError && error.issues ? { issues: error.issues } : {}) } } };
    }
  }

  /**
   * Dispatch one caller-supplied envelope (CLI `exec`). The adapter fills missing envelope fields and forces its own
   * actor, so a command file cannot claim the interactive `user` actor to skip the confirmation policy.
   */
  async dispatchEnvelope(input: Record<string, unknown>): Promise<MutationOutcome> {
    if (this.readOnly) throw new ToolError('tool.read-only', 'The session is read-only');
    const envelope = { commandVersion: '1.0', commandId: this.host.newId(), projectId: this.project.id,
      issuedAt: new Date(this.host.now()).toISOString(), ...input,
      actor: { kind: this.host.actor, ...(typeof (input.actor as { id?: unknown } | undefined)?.id === 'string'
        ? { id: (input.actor as { id: string }).id } : {}) } } as unknown as CommandEnvelopeV1;
    return this.apply(envelope);
  }

  private envelope(type: string, payload: unknown, extra: { dryRun?: boolean; commandId?: string; confirmsDryRun?: string } = {}): CommandEnvelopeV1 {
    return { commandVersion: '1.0', commandId: extra.commandId ?? this.host.newId(), projectId: this.project.id, type, payload,
      expectedRevision: this.revision, issuedAt: new Date(this.host.now()).toISOString(), actor: { kind: this.host.actor },
      ...(extra.dryRun ? { dryRun: true } : {}),
      ...(extra.confirmsDryRun === undefined ? {} : { confirmsDryRun: extra.confirmsDryRun }) } as unknown as CommandEnvelopeV1;
  }

  private async apply(envelope: CommandEnvelopeV1, attachments: Record<string, Uint8Array> = {}): Promise<MutationOutcome> {
    const result = await this.backend.dispatch(envelope, attachments);
    const outcome: MutationOutcome = { commandId: result.commandId, status: result.status, revision: result.revision,
      changedIds: result.changedIds, patchSummary: result.patchSummary, diagnostics: result.diagnostics };
    if (result.status === 'dry-run') {
      outcome.confirmation = { confirmsDryRun: result.commandId, revision: result.revision, expiresInSeconds: 600 };
    }
    return outcome;
  }

  private async run(name: string, input: Record<string, unknown>): Promise<unknown> {
    const extra = { ...(input.dryRun === true ? { dryRun: true } : {}),
      ...(typeof input.commandId === 'string' ? { commandId: input.commandId } : {}) };
    switch (name) {
      case 'project_summary': return this.query({ type: 'project.summary' });
      case 'list_icons': return { icons: this.query({ type: 'icon.list', params: {
        ...(typeof input.tag === 'string' ? { tag: input.tag } : {}),
        ...(typeof input.nameContains === 'string' ? { nameContains: input.nameContains } : {}) } }) };
      case 'get_icon': return this.query({ type: 'icon.get', params: { iconId: input.iconId as string } });
      case 'validate_project': return { diagnostics: projectDiagnostics(this.project, input.iconIds as string[] | undefined) };
      case 'import_svg': return this.importSvg(input, extra);
      case 'trace_image': return this.traceImage(input, extra);
      case 'create_icon_from_primitives': return this.apply(this.envelope('icon.add',
        { icon: this.buildIcon(input) }, extra));
      case 'apply_set_style': return this.apply(this.envelope('set.applyStyle', { iconIds: input.iconIds,
        changes: (input.changes as string[]).map(op => ({ op })) },
      { ...extra, ...(typeof input.confirmsDryRun === 'string' ? { confirmsDryRun: input.confirmsDryRun } : {}) }));
      case 'apply_fix': return this.apply(this.envelope('rule.applyFix', { diagnostic: this.fixDiagnostic(input) }, extra));
      case 'create_variant': {
        const variant: VariantV1 = { id: this.host.newId(), name: input.name as string,
          dimensions: input.dimensions as VariantV1['dimensions'], overrides: (input.overrides ?? []) as VariantV1['overrides'] };
        return this.apply(this.envelope('variant.add', { iconId: input.iconId, variant }, extra));
      }
      case 'compile_profile': return this.compile(input);
      case 'compile_framework_packages': return this.compile(input, true);
      default: throw new ToolError('tool.unknown');
    }
  }

  private async traceImage(input: Record<string, unknown>, extra: { dryRun?: boolean; commandId?: string }): Promise<MutationOutcome> {
    if (!this.host.traceImage) throw new ToolError('tool.unavailable', 'This host cannot trace images');
    const options: TraceImageOptions = {};
    if (input.threshold !== undefined) options.threshold = input.threshold as number | 'otsu';
    for (const key of ['invert', 'smoothUpscale', 'keepBackground'] as const) if (typeof input[key] === 'boolean') options[key] = input[key] as boolean;
    if (input.colors !== undefined) options.colors = input.colors as number | 'auto';
    if (input.layering === 'stacked' || input.layering === 'cutout') options.layering = input.layering;
    for (const key of ['smoothness', 'removeSpecks', 'simplify'] as const) if (typeof input[key] === 'number') options[key] = input[key] as number;
    const { grid } = this.project.designSystem;
    options.grid = input.grid === 16 || input.grid === 24 || input.grid === 32 ? input.grid : grid.width === 16 || grid.width === 32 ? grid.width : 24;
    const traced = await this.host.traceImage(input.path as string, options);
    return this.importSvg({ ...input, svg: new TextDecoder().decode(traced.svg), name: input.name ?? traced.fileName.replace(/\.[A-Za-z0-9]+$/, ''),
      source: input.source ?? `Traced from bitmap ${traced.fileName}`, path: undefined }, extra, traced.tracedFrom);
  }

  private async importSvg(input: Record<string, unknown>, extra: { dryRun?: boolean; commandId?: string },
    tracedFrom?: TracedFromV1): Promise<MutationOutcome> {
    if (!this.host.prepareImport) throw new ToolError('tool.unavailable', 'This host cannot import SVG');
    let bytes: Uint8Array;
    let base = typeof input.name === 'string' ? input.name : undefined;
    if (typeof input.path === 'string') {
      if (!this.host.readSvg) throw new ToolError('tool.unavailable', 'This host has no file access');
      bytes = await this.host.readSvg(input.path);
      base ??= input.path.split(/[\\/]/).pop();
    } else {
      bytes = new TextEncoder().encode(input.svg as string);
    }
    if (bytes.length > MAX_SVG_BYTES) throw new ToolError('import.source-limit', 'SVG exceeds 2 MB');
    const name = uniqueName(this.project, slugify(base ?? 'imported-icon'));
    const { grid, safeArea } = this.project.designSystem;
    const prepared = await this.host.prepareImport(bytes, { iconId: this.host.newId(), provenanceId: this.host.newId(), name,
      fit: { width: grid.width, height: grid.height, safeArea: { ...safeArea } }, ...(input.strict === true ? { strict: true } : {}) });
    const provenance: ProvenanceRecordV1 = { ...prepared.provenance,
      ...(typeof input.license === 'string' ? { license: input.license } : {}),
      ...(typeof input.source === 'string' ? { source: input.source } : {}),
      ...(typeof input.author === 'string' ? { author: input.author } : {}),
      ...(typeof input.attribution === 'string' ? { attribution: input.attribution } : {}),
      ...(tracedFrom ? { tracedFrom } : {}) };
    const sha = provenance.originalSha256;
    const diagnostics = prepared.diagnostics.map(({ code, severity, message }) => ({ code, severity, message }));
    const icon = tracedFrom ? { ...prepared.icon, nodes: nameTracedLayers(prepared.icon.nodes, tracedFrom) } : prepared.icon;
    const outcome = await this.apply(this.envelope('icon.importSvg', { icon, provenance, diagnostics }, extra),
      sha ? { [`originals/${sha}.svg`]: prepared.originalSvg } : {});
    return prepared.conversions?.length ? { ...outcome, conversions: prepared.conversions } : outcome;
  }

  private buildIcon(input: Record<string, unknown>): IconV1 {
    const { designSystem: ds } = this.project;
    const filled = ds.style === 'filled';
    const token: PaintV1 = { kind: 'token', token: ds.defaultPaintToken };
    const stroke = (given: Record<string, unknown> | undefined): StrokeV1 => ({ paint: (given?.paint as PaintV1 | undefined) ?? token,
      width: (given?.width as number | undefined) ?? ds.stroke.width, cap: (given?.cap as StrokeV1['cap'] | undefined) ?? ds.stroke.cap,
      join: (given?.join as StrokeV1['join'] | undefined) ?? ds.stroke.join,
      miterLimit: (given?.miterLimit as number | undefined) ?? ds.stroke.miterLimit });
    const nodes = (input.shapes as Record<string, unknown>[]).map((shape): SceneNodeV1 => {
      const base = { id: this.host.newId(), visible: true, locked: false };
      const fill = (shape.fill as PaintV1 | undefined) ?? (filled ? token : { kind: 'none' as const });
      const outline = shape.stroke !== undefined || !filled ? stroke(shape.stroke as Record<string, unknown> | undefined) : undefined;
      switch (shape.type) {
        case 'rect': return { ...base, type: 'rect', x: shape.x as number, y: shape.y as number, width: shape.width as number,
          height: shape.height as number, rx: (shape.rx ?? shape.ry ?? 0) as number, ry: (shape.ry ?? shape.rx ?? 0) as number,
          fill, ...(outline ? { stroke: outline } : {}) };
        case 'ellipse': return { ...base, type: 'ellipse', cx: shape.cx as number, cy: shape.cy as number,
          rx: shape.rx as number, ry: shape.ry as number, fill, ...(outline ? { stroke: outline } : {}) };
        case 'line': return { ...base, type: 'line', x1: shape.x1 as number, y1: shape.y1 as number, x2: shape.x2 as number,
          y2: shape.y2 as number, stroke: stroke(shape.stroke as Record<string, unknown> | undefined) };
        default: return { ...base, type: 'polyline', points: shape.points as number[], closed: shape.closed as boolean,
          fill, ...(outline ? { stroke: outline } : {}) };
      }
    });
    return { id: this.host.newId(), name: input.name as string, aliases: [], tags: (input.tags as string[] | undefined) ?? [],
      viewBox: [0, 0, ds.grid.width, ds.grid.height], variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [], nodes };
  }

  private fixDiagnostic(input: Record<string, unknown>): unknown {
    const icon = this.project.icons.find(candidate => candidate.id === input.iconId);
    if (!icon) throw new ToolError('icon.not-found');
    const found = evaluateIconRules(this.project, icon).find(({ diagnostic }) => diagnostic.code === input.code
      && diagnostic.nodeId === input.nodeId && diagnostic.segmentIndex === input.segmentIndex);
    if (!found) throw new ToolError('rule.fix.not-found', 'No current diagnostic matches the code and location');
    if (!found.fix) throw new ToolError('rule.fix.unsupported', 'The diagnostic has no mechanical fix');
    const { diagnostic } = found;
    return { code: diagnostic.code, severity: diagnostic.severity, iconId: diagnostic.iconId, message: diagnostic.message,
      remediation: diagnostic.remediation,
      ...(diagnostic.nodeId === undefined ? {} : { nodeId: diagnostic.nodeId }),
      ...(diagnostic.segmentIndex === undefined ? {} : { segmentIndex: diagnostic.segmentIndex }),
      fix: this.envelope(found.fix.type, found.fix.payload) };
  }

  private async compile(input: Record<string, unknown>, framework = false): Promise<unknown> {
    const profileName = input.profileName as string;
    if (framework && !this.host.compileFramework) throw new ToolError('tool.unavailable', 'This host cannot build framework packages');
    const result = framework
      ? await this.host.compileFramework!(this.project, profileName, { frameworks: input.frameworks as FrameworkPackageRequest['frameworks'],
        packageName: input.packageName as string, version: (input.packageVersion as string | undefined) ?? '0.1.0',
        elementPrefix: (input.elementPrefix as string | undefined) ?? 'if' })
      : this.host.compile ? await this.host.compile(this.project, profileName)
        : this.query({ type: 'compile.run', params: { profileName } });
    const { files, ...rest } = result;
    if (typeof input.outDir !== 'string') return rest;
    if (result.status !== 'compiled') return rest;
    if (!this.host.writeArtifacts) throw new ToolError('tool.unavailable', 'This host cannot write artifacts');
    return { ...rest, writtenTo: await this.host.writeArtifacts(input.outDir, files) };
  }

  listResources(): typeof RESOURCES { return RESOURCES; }
  listResourceTemplates(): typeof RESOURCE_TEMPLATES { return RESOURCE_TEMPLATES; }

  async readResource(uri: string): Promise<ResourceContents> {
    let data: unknown;
    const icon = /^iconforge:\/\/icon\/([0-9a-f-]{36})$/.exec(uri);
    if (uri === 'iconforge://project/summary') data = this.query({ type: 'project.summary' });
    else if (uri === 'iconforge://project/icons') data = this.query({ type: 'icon.list' });
    else if (uri === 'iconforge://project/diagnostics') data = projectDiagnostics(this.project);
    else if (uri === 'iconforge://schemas/commands') {
      // Loaded on demand: the schema is most of the WebMCP adapter's size, and browsers never read this resource.
      await import('@iconforge/application/command-schemas');
      data = this.query({ type: 'command.schemas' });
    }
    else if (icon) data = this.query({ type: 'icon.get', params: { iconId: icon[1]! } });
    else throw new ToolError('resource.unknown');
    return { uri, mimeType: 'application/json', text: JSON.stringify(data) };
  }
}
