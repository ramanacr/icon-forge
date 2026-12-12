import { assertProject, type ExportProfileV1, type IconV1, type ProjectV1, type SceneNodeV1, type UUID } from '@iconforge/project-model';
import type { CommandEnvelopeV1 } from '@iconforge/commands';
import { evaluateIconRules } from '@iconforge/rules';
import { compileSpriteProfile, compileSvgProfile, SVG_COMPILER_VERSION } from '@iconforge/compiler-core';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

/**
 * Read-only query layer (SC §7 "Queries"): no revision change, never journalled, pure over a project snapshot.
 * Adapters (UI, CLI, MCP) call `runQuery`; they never read project internals directly.
 */
export type QueryV1 =
  | { type: 'project.summary'; params?: Record<string, never> }
  | { type: 'icon.list'; params?: { tag?: string; nameContains?: string } }
  | { type: 'icon.get'; params: { iconId: UUID } }
  | { type: 'rule.validate'; params?: { iconIds?: UUID[] } }
  | { type: 'compile.run'; params: { profileName: string } }
  | { type: 'compile.capabilities'; params?: Record<string, never> }
  | { type: 'exportProfile.list'; params?: Record<string, never> }
  | { type: 'command.schemas'; params?: { type?: CommandEnvelopeV1['type'] } };

export const QUERY_TYPES: readonly QueryV1['type'][] = ['project.summary', 'icon.list', 'icon.get', 'rule.validate',
  'compile.run', 'compile.capabilities', 'exportProfile.list', 'command.schemas'];

export interface DiagnosticV1 {
  severity: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  /** What to change to resolve the diagnostic (rule diagnostics only). */
  remediation?: string;
  objectId?: UUID;
  location?: { iconId?: UUID; nodeId?: UUID; segmentIndex?: number };
  fix?: CommandEnvelopeV1;
}
export interface ArtifactRefV1 { path: string; mediaType: string; bytes: number; sha256: string }

export interface ProjectSummaryV1 {
  id: UUID; name: string; schemaVersion: string; revision: number;
  grid: { width: number; height: number }; style: string;
  counts: { icons: number; components: number; tokens: number; exportProfiles: number; provenance: number };
}
export interface IconListItemV1 { id: UUID; name: string; aliases: string[]; tags: string[]; nodeCount: number; variantCount: number }
export interface CompileCapabilityV1 { target: ExportProfileV1['target']; available: boolean; reason?: string }
export interface CompileRunResultV1 {
  status: 'compiled' | 'rejected';
  revision: number;
  artifacts: ArtifactRefV1[];
  /** Artifact bytes keyed by path, including manifest.json; adapters decide where (or whether) to write them. */
  files: Record<string, Uint8Array>;
  diagnostics: DiagnosticV1[];
}

/** Supplied by adapters so fix proposals can be full, dry-runnable envelopes; queries never mint IDs or read clocks. */
export interface FixEnvelopeContext { newId: () => UUID; issuedAt: string; actor: CommandEnvelopeV1['actor'] }

export interface QueryResultMap {
  'project.summary': ProjectSummaryV1;
  'icon.list': IconListItemV1[];
  'icon.get': IconV1;
  'rule.validate': DiagnosticV1[];
  'compile.run': CompileRunResultV1;
  'compile.capabilities': { compilerVersion: string; targets: CompileCapabilityV1[] };
  'exportProfile.list': ExportProfileV1[];
  'command.schemas': { commandVersion: '1.0'; schema: Readonly<Record<string, unknown>>; types: string[] };
}

let commandSchema: Readonly<Record<string, unknown>> | undefined;

/**
 * Installs the generated command schema for the `command.schemas` query. Importing
 * `@iconforge/application/command-schemas` does this; the schema is large, so bundles that never answer that query
 * (the browser WebMCP adapter loads it only when the schema resource is read) do not carry it.
 */
export function installCommandSchema(schema: Readonly<Record<string, unknown>>): void { commandSchema = schema; }

function countNodes(nodes: readonly SceneNodeV1[]): number {
  return nodes.reduce((total, node) => total + 1 + (node.type === 'group' ? countNodes(node.children) : 0), 0);
}

function commandTypes(schema: Readonly<Record<string, unknown>>): string[] {
  const defs = (schema as { $defs?: Record<string, unknown> }).$defs ?? {};
  const found = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (value === null || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    const type = (record.properties as Record<string, { const?: unknown }> | undefined)?.type?.const;
    if (typeof type === 'string' && record.properties && 'payload' in (record.properties as object)) found.add(type);
    Object.values(record).forEach(visit);
  };
  visit(defs);
  return [...found].sort();
}

const TARGETS: CompileCapabilityV1[] = [
  { target: 'svg', available: true }, { target: 'sprite', available: true },
  { target: 'png', available: false, reason: 'compile.target-not-in-compiler-core' },
  { target: 'ico', available: false, reason: 'compile.target-not-in-compiler-core' },
  { target: 'font', available: false, reason: 'compile.target-not-in-compiler-core' },
  { target: 'project', available: false, reason: 'compile.target-not-in-compiler-core' },
];

export function runQuery<T extends QueryV1['type']>(input: ProjectV1, query: Extract<QueryV1, { type: T }>,
  context?: FixEnvelopeContext): QueryResultMap[T] {
  return execute(input, query, context) as QueryResultMap[T];
}

function execute(input: ProjectV1, query: QueryV1, context?: FixEnvelopeContext): QueryResultMap[QueryV1['type']] {
  if (query.type === 'command.schemas') {
    if (commandSchema === undefined) throw new TypeError('query.command-schemas.unavailable');
    const types = commandTypes(commandSchema);
    const requested = query.params?.type;
    if (requested !== undefined && !types.includes(requested)) throw new TypeError('query.command-type.unknown');
    return { commandVersion: '1.0', schema: structuredClone(commandSchema),
      types: requested === undefined ? types : [requested] };
  }
  if (query.type === 'compile.capabilities') {
    return { compilerVersion: SVG_COMPILER_VERSION, targets: structuredClone(TARGETS) };
  }
  const project = assertProject(structuredClone(input));
  switch (query.type) {
    case 'project.summary':
      return { id: project.id, name: project.name, schemaVersion: project.schemaVersion, revision: project.revision,
        grid: { ...project.designSystem.grid }, style: project.designSystem.style,
        counts: { icons: project.icons.length, components: project.components.length, tokens: project.tokens.length,
          exportProfiles: project.exportProfiles.length, provenance: project.provenance.length } };
    case 'icon.list': {
      const { tag, nameContains } = query.params ?? {};
      return project.icons
        .filter(icon => (tag === undefined || icon.tags.includes(tag))
          && (nameContains === undefined || icon.name.includes(nameContains.toLowerCase())))
        .map(icon => ({ id: icon.id, name: icon.name, aliases: [...icon.aliases], tags: [...icon.tags],
          nodeCount: countNodes(icon.nodes), variantCount: icon.variants.length }));
    }
    case 'icon.get': {
      const icon = project.icons.find(candidate => candidate.id === query.params.iconId);
      if (!icon) throw new TypeError('icon.not-found');
      return icon;
    }
    case 'rule.validate': {
      const ids = query.params?.iconIds;
      if (ids && ids.some(id => !project.icons.some(icon => icon.id === id))) throw new TypeError('icon.not-found');
      const icons = ids ? project.icons.filter(icon => ids.includes(icon.id)) : project.icons;
      return icons.flatMap(icon => evaluateIconRules(project, icon).map(({ diagnostic, fix }): DiagnosticV1 => {
        const proposal = context ? fix : null;
        return { severity: diagnostic.severity, code: diagnostic.code, message: diagnostic.message,
          remediation: diagnostic.remediation, objectId: diagnostic.nodeId ?? diagnostic.iconId,
          location: { iconId: diagnostic.iconId,
            ...(diagnostic.nodeId === undefined ? {} : { nodeId: diagnostic.nodeId }),
            ...(diagnostic.segmentIndex === undefined ? {} : { segmentIndex: diagnostic.segmentIndex }) },
          ...(proposal && context ? { fix: { commandVersion: '1.0', commandId: context.newId(), projectId: project.id,
            expectedRevision: project.revision, dryRun: true, issuedAt: context.issuedAt, actor: context.actor,
            type: proposal.type, payload: proposal.payload } as CommandEnvelopeV1 } : {}) };
      }));
    }
    case 'exportProfile.list':
      return project.exportProfiles;
    case 'compile.run': {
      const profile = project.exportProfiles.find(candidate => candidate.name === query.params.profileName);
      const reject = (code: string, message: string): CompileRunResultV1 => ({ status: 'rejected', revision: project.revision,
        artifacts: [], files: {}, diagnostics: [{ severity: 'error', code, message }] });
      if (!profile) return reject('compile.profile.not-found', `No export profile named "${query.params.profileName}"`);
      if (profile.target !== 'svg' && profile.target !== 'sprite') {
        return reject('compile.profile.unsupported', `Target "${profile.target}" is not compiled by compiler-core yet`);
      }
      const build = profile.target === 'svg' ? compileSvgProfile(project, profile.name) : compileSpriteProfile(project, profile.name);
      const files: Record<string, Uint8Array> = { ...build.artifacts, 'manifest.json': build.manifestBytes };
      const artifacts = Object.entries(files).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: bytesToHex(sha256(bytes)),
          mediaType: path.endsWith('.json') ? 'application/json' : 'image/svg+xml' }));
      return { status: 'compiled', revision: project.revision, artifacts, files, diagnostics: [] };
    }
  }
  throw new TypeError('query.unknown');
}
