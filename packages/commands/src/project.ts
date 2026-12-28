import { assertProject, canonicalJson, quantize, quantizeMatrix, type ColorTokenV1, type ComponentV1, type DesignSystemV1, type ExportProfileV1, type IconV1, type MatrixV1, type PaintV1, type ParamValueV1, type PathDataV1, type ProjectV1, type ProvenanceRecordV1, type StrokeV1,
  type SceneNodeV1, type UUID, type VariantV1 } from '@iconforge/project-model';
import { duplicateIcon } from './duplicate.js';
import { applyPathEdits, type PathSegmentEditV1 } from './path-edit.js';
import { recipeEdit, type RecipeCommand } from './recipe-ops.js';
import { booleanEdit, outlineEdit, reshapeEdit, sourceEdit, type BooleanOpV1, type ReshapeOpV1 } from './node-ops.js';
import { findNodePath, hasLockedAncestor, nodeArrayAt, removalOrder } from './scene-path.js';
import { cornerRadiusNeedsPolicy, expectedCornerRadius, isRuleCode, paintFollowsPolicy, proposeRuleFix, type RuleDiagnostic,
  type RuleFixProposal } from '@iconforge/rules';

// Who issued a command; a named type so the generated schema holds it once in `$defs` instead of in every command.
export interface CommandActorV1 { kind: 'user' | 'cli' | 'mcp' | 'webmcp' | 'ai-proposal'; id?: string }

interface EnvelopeBase {
  commandVersion: '1.0';
  commandId: UUID;
  projectId: UUID;
  expectedRevision?: number;
  dryRun?: boolean;
  confirmsDryRun?: UUID;
  issuedAt: string;
  actor: CommandActorV1;
}

/**
 * A rule fix as carried by `rule.applyFix`. The wire schema checks the envelope and the fix kind; the payload is not
 * schema-expanded because the handler recomputes the proposal for the current diagnostic and revision and requires the
 * submitted `type` and `payload` to match it exactly (canonical JSON), which is strictly stronger than a shape check.
 * The typed shapes live in `RuleFixProposal`.
 */
export type RuleFixCommand = EnvelopeBase & { type: RuleFixProposal['type']; payload: Record<string, unknown> };

export type ProjectCommand = EnvelopeBase & (
  | { type: 'project.create'; payload: { id: UUID; name: string; designSystem?: DesignSystemV1 } }
  | { type: 'project.rename'; payload: { name: string } }
  | { type: 'project.updateDesignSystem'; payload: { patch: Partial<DesignSystemV1> } }
  | { type: 'token.upsert'; payload: { token: ColorTokenV1 } }
  | { type: 'token.remove'; payload: { name: string } }
  | { type: 'icon.add'; payload: { icon: IconV1 } }
  /** ICON_RECIPE: an icon whose geometry is the evaluated recipe; the recipe document is stored with the project (`recipeRef`). */
  | { type: 'icon.addFromRecipe'; payload: { icon: IconV1; recipe: Record<string, unknown> } }
  | { type: 'icon.applyRecipe'; payload: { iconId: UUID; recipeId: UUID; recipe: Record<string, unknown>; viewBox: IconV1['viewBox']; nodes: SceneNodeV1[] } }
  | { type: 'icon.importSvg'; payload: { icon: IconV1; provenance: ProvenanceRecordV1; diagnostics: ImportDiagnosticV1[] } }
  | { type: 'icon.rename'; payload: { iconId: UUID; name: string } }
  | { type: 'icon.updateMetadata'; payload: { iconId: UUID; patch: IconMetadataPatch } }
  | { type: 'icon.remove'; payload: { iconId: UUID } }
  | { type: 'icon.duplicate'; payload: { iconId: UUID; newIconId: UUID; idMap: Record<UUID, UUID> } }
  | { type: 'variant.add'; payload: { iconId: UUID; variant: VariantV1 } }
  | { type: 'variant.update'; payload: { iconId: UUID; variant: VariantV1 } }
  | { type: 'variant.remove'; payload: { iconId: UUID; variantId: UUID } }
  | { type: 'component.add'; payload: { component: ComponentV1 } }
  | { type: 'component.update'; payload: { component: ComponentV1 } }
  | { type: 'component.remove'; payload: { componentId: UUID } }
  | { type: 'component.instantiate'; payload: { iconId: UUID; parentId?: UUID; index: number; nodeId: UUID; componentId: UUID;
    arguments: Record<string, ParamValueV1>; transform?: MatrixV1 } }
  | { type: 'node.add'; payload: { iconId: UUID; parentId?: UUID; index: number; node: SceneNodeV1 } }
  | { type: 'node.update'; payload: { iconId: UUID; nodeId: UUID; ops: NodeUpdateOp[] } }
  | { type: 'node.remove'; payload: { iconId: UUID; nodeIds: UUID[] } }
  | { type: 'node.reorder'; payload: { iconId: UUID; nodeId: UUID; parentId?: UUID; index: number } }
  | { type: 'node.group'; payload: { iconId: UUID; nodeIds: UUID[]; groupId: UUID; index: number } }
  | { type: 'node.ungroup'; payload: { iconId: UUID; groupId: UUID } }
  | { type: 'selection.transform'; payload: { iconId: UUID; nodeIds: UUID[]; matrix: MatrixV1 } }
  | { type: 'selection.transformMany'; payload: { iconId: UUID; transforms: { nodeId: UUID; matrix: MatrixV1 }[] } }
  | { type: 'path.editSegments'; payload: { iconId: UUID; nodeId: UUID; edits: PathSegmentEditV1[] } }
  /** SC §7. `result` is the quantized geometry-engine output for `op` folded over `nodeIds` in scene order; the pure handler validates operands. */
  | { type: 'node.boolean'; payload: { iconId: UUID; nodeIds: UUID[]; op: BooleanOpV1; resultId: UUID; result: PathDataV1 } }
  /** SC §7 / ADR-022. `results[i]` is the outline engine output for `nodeIds[i]`, becoming path node `resultIds[i]`. */
  | { type: 'node.outlineStroke'; payload: { iconId: UUID; nodeIds: UUID[]; resultIds: UUID[]; results: PathDataV1[] } }
  /** Offset or corner rounding of filled shapes. `results[i]` is the engine output for `nodeIds[i]`, replacing that node in place. */
  | { type: 'node.reshapeFill'; payload: { iconId: UUID; nodeIds: UUID[]; op: ReshapeOpV1; results: PathDataV1[] } }
  /** SC §7. Live SVG editor: `nodes` and `viewBox` are the importer's reconciled result; `idHints` lists the preserved node ids. */
  | { type: 'source.replaceIcon'; payload: { iconId: UUID; source: string; idHints: UUID[]; viewBox: IconV1['viewBox']; nodes: SceneNodeV1[] } }
  | { type: 'set.applyStyle'; payload: { iconIds: UUID[]; changes: StyleChange[] } }
  | { type: 'rule.applyFix'; payload: { diagnostic: RuleDiagnostic & { fix: RuleFixCommand } } }
  | { type: 'exportProfile.upsert'; payload: { profile: ExportProfileV1 } }
  | { type: 'exportProfile.remove'; payload: { profileId: UUID } }
);

export interface ImportDiagnosticV1 {
  code: string;
  severity: 'info' | 'warning';
  message: string;
}

/** Explicit node field operations; callers cannot merge arbitrary scene data. */
export type NodeUpdateOp =
  | { op: 'setFill'; fill: PaintV1 | null }
  | { op: 'setStroke'; stroke: StrokeV1 | null }
  | { op: 'setCornerRadius'; radius: number }
  | { op: 'setVisible'; value: boolean }
  | { op: 'setLocked'; value: boolean }
  /** Expert numeric inspector: exact primitive geometry; `geometry.type` must match the node. */
  | { op: 'setGeometry'; geometry: NodeGeometryV1 }
  /** Expert numeric inspector: exact quantized node matrix; null removes it (identity). */
  | { op: 'setTransform'; transform: MatrixV1 | null }
  | { op: 'setOpacity'; opacity: number | null }
  | { op: 'setFillRule'; fillRule: 'nonzero' | 'evenodd' }
  /** Component instances only: replaces the instance arguments (validated against the component's parameters). */
  | { op: 'setArguments'; arguments: Record<string, ParamValueV1> };

export type NodeGeometryV1 =
  | { type: 'rect'; x: number; y: number; width: number; height: number }
  | { type: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { type: 'line'; x1: number; y1: number; x2: number; y2: number }
  /** Flat x, y pairs; at least two points. Used by the grid-alignment fix. */
  | { type: 'polyline'; points: number[] };

/** Same bound as a polyline imported or drawn through the editor (path edits are bounded by 4096 operations). */
const MAX_POLYLINE_VALUES = 8192;
const GEOMETRY_KEYS = { rect: ['x', 'y', 'width', 'height'], ellipse: ['cx', 'cy', 'rx', 'ry'],
  line: ['x1', 'y1', 'x2', 'y2'] } as const;
const POSITIVE_KEYS = new Set(['width', 'height', 'rx', 'ry']);

/**
 * Batch normalization capabilities (SC §7). Each copies a set policy onto scene nodes:
 * `setStrokePolicy` the stroke width/cap/join/miter limit of painted strokes, `setCornerPolicy` the corner radius
 * of rectangles (clamped to fit), `setPaintPolicy` the default paint token for painted fills and strokes.
 */
export type StyleChange = { op: 'setStrokePolicy' } | { op: 'setCornerPolicy' } | { op: 'setPaintPolicy' };

export type IconMetadataPatch = Partial<Pick<IconV1, 'aliases' | 'tags' | 'accessibility' | 'ruleOverrides'>> & {
  /** Explicit null removes the optional font mapping. */
  font?: IconV1['font'] | null;
  /** Schema 1.1 motion; explicit null removes it. */
  motion?: IconV1['motion'] | null;
  /** Schema 1.1 done mark; explicit null removes it. */
  done?: true | null;
};

export type HistoryCommand = EnvelopeBase & (
  | { type: 'history.undo'; payload: Record<string, never> }
  | { type: 'history.redo'; payload: Record<string, never> }
);

export type CommandEnvelopeV1 = ProjectCommand | HistoryCommand;

export type StructuralPatch =
  | { op: 'replace'; path: string[]; before: unknown; after: unknown }
  | { op: 'insert' | 'remove'; path: string[]; value: unknown };

export interface HandlerResult {
  project: ProjectV1;
  patches: StructuralPatch[];
  inversePatches: StructuralPatch[];
  result: {
    commandId: UUID;
    status: 'applied' | 'dry-run';
    revision: number;
    changedIds: UUID[];
    patchSummary: { added: number; updated: number; removed: number; iconsAffected: UUID[] };
    diagnostics: ImportDiagnosticV1[];
  };
}

const DEFAULT_DESIGN_SYSTEM: DesignSystemV1 = {
  grid: { width: 24, height: 24 },
  safeArea: { top: 2, right: 2, bottom: 2, left: 2 },
  style: 'outline',
  stroke: { width: 1.75, cap: 'round', join: 'round', miterLimit: 4 },
  cornerRadius: 2,
  defaultPaintToken: 'currentColor',
  naming: { pattern: 'kebab', reserved: [] },
  severities: {},
};

export type IconGridPreset = 16 | 24 | 32;

export function defaultDesignSystem(gridSize: IconGridPreset = 24): DesignSystemV1 {
  const margin = gridSize === 16 ? 1 : gridSize === 32 ? 3 : 2;
  return { ...structuredClone(DEFAULT_DESIGN_SYSTEM), grid: { width: gridSize, height: gridSize },
    safeArea: { top: margin, right: margin, bottom: margin, left: margin } };
}

function validName(name: string): void {
  if (name.length < 1 || name.length > 120) throw new TypeError('project.name.invalid');
}

function tokenIsUsed(project: ProjectV1, name: string): boolean {
  if (project.designSystem.defaultPaintToken === name) return true;
  const paintUses = (paint: PaintV1 | null | undefined): boolean => paint?.kind === 'token' && paint.token === name;
  const nodeUses = (node: SceneNodeV1): boolean =>
    ('fill' in node && paintUses(node.fill)) || ('stroke' in node && node.stroke !== undefined && paintUses(node.stroke.paint))
    || (node.type === 'group' && node.children.some(nodeUses));
  return project.components.some(component => component.nodes.some(nodeUses))
    || project.icons.some(icon => icon.nodes.some(nodeUses) || icon.variants.some(variant => variant.overrides.some(override =>
      override.op === 'replaceNode' ? nodeUses(override.node)
        : override.op === 'setFill' ? paintUses(override.fill)
          : override.op === 'setStroke' ? override.stroke !== null && paintUses(override.stroke.paint) : false)));
}

function componentIsUsed(project: ProjectV1, id: UUID): boolean {
  const uses = (node: SceneNodeV1): boolean => node.type === 'instance' && node.componentId === id
    || node.type === 'group' && node.children.some(uses);
  return project.components.some(component => component.nodes.some(uses))
    || project.icons.some(icon => icon.nodes.some(uses) || icon.variants.some(variant => variant.overrides.some(override =>
      override.op === 'replaceNode' && uses(override.node))));
}

export function applyProjectCommand(project: ProjectV1 | null, command: ProjectCommand): HandlerResult {
  if (command.commandVersion !== '1.0') throw new TypeError('command.version.unsupported');
  if (command.type === 'project.create') {
    if (project !== null || command.projectId !== command.payload.id) throw new TypeError('project.create.invalid-target');
    validName(command.payload.name);
    const next: ProjectV1 = assertProject({
      schemaVersion: '1.1', id: command.payload.id, name: command.payload.name, revision: 1,
      designSystem: command.payload.designSystem ?? DEFAULT_DESIGN_SYSTEM,
      tokens: [], components: [], icons: [], exportProfiles: [], provenance: [],
    });
    return {
      project: next,
      patches: [{ op: 'replace', path: [], before: null, after: next }],
      inversePatches: [{ op: 'replace', path: [], before: next, after: null }],
      result: { commandId: command.commandId, status: command.dryRun ? 'dry-run' : 'applied', revision: 1,
        changedIds: [next.id], patchSummary: { added: 1, updated: 0, removed: 0, iconsAffected: [] }, diagnostics: [] },
    };
  }
  if (project === null || command.projectId !== project.id) throw new TypeError('project.not-found');
  if (command.expectedRevision !== undefined && command.expectedRevision !== project.revision) {
    throw new TypeError('revision.conflict');
  }
  if (command.type === 'rule.applyFix') {
    const { diagnostic } = command.payload;
    const proposed = proposeRuleFix(project, diagnostic);
    const fix = diagnostic.fix;
    if (!proposed || fix.projectId !== project.id || fix.expectedRevision !== project.revision
      || canonicalJson({ type: fix.type, payload: fix.payload }) !== canonicalJson(proposed)) {
      throw new TypeError('rule.fix.stale-or-unsupported');
    }
    return applyProjectCommand(project, { commandVersion: '1.0', commandId: command.commandId,
      projectId: project.id, issuedAt: command.issuedAt, actor: command.actor,
      expectedRevision: project.revision, dryRun: command.dryRun ?? false,
      ...(command.confirmsDryRun === undefined ? {} : { confirmsDryRun: command.confirmsDryRun }),
      type: fix.type, payload: fix.payload } as ProjectCommand);
  }
  if (command.type === 'icon.importSvg') {
    const { icon, provenance, diagnostics } = command.payload;
    if (icon.provenanceIds.length !== 1 || icon.provenanceIds[0] !== provenance.id
      || !provenance.originalSha256 || !/^[0-9a-f]{64}$/.test(provenance.originalSha256)
      || project.icons.some(existing => existing.id === icon.id)
      || project.provenance.some(existing => existing.id === provenance.id)) {
      throw new TypeError('icon.importSvg.invalid-payload');
    }
    const icons = [...project.icons, structuredClone(icon)];
    const records = [...project.provenance, structuredClone(provenance)];
    const next = assertProject({ ...project, icons, provenance: records, revision: project.revision + 1 });
    const iconPath = ['icons', String(project.icons.length)];
    const provenancePath = ['provenance', String(project.provenance.length)];
    return { project: next,
      patches: [{ op: 'insert', path: provenancePath, value: provenance }, { op: 'insert', path: iconPath, value: icon }],
      inversePatches: [{ op: 'remove', path: iconPath, value: icon }, { op: 'remove', path: provenancePath, value: provenance }],
      result: { commandId: command.commandId, status: command.dryRun ? 'dry-run' : 'applied', revision: next.revision,
        changedIds: [icon.id, provenance.id], patchSummary: { added: 2, updated: 0, removed: 0, iconsAffected: [icon.id] },
        diagnostics: structuredClone(diagnostics) } };
  }
  if (command.type === 'project.rename') {
    validName(command.payload.name);
    const next = assertProject({ ...project, name: command.payload.name, revision: project.revision + 1 });
    return {
      project: next,
      patches: [{ op: 'replace', path: ['name'], before: project.name, after: next.name }],
      inversePatches: [{ op: 'replace', path: ['name'], before: next.name, after: project.name }],
      result: { commandId: command.commandId, status: command.dryRun ? 'dry-run' : 'applied', revision: next.revision,
        changedIds: [project.id], patchSummary: { added: 0, updated: 1, removed: 0, iconsAffected: [] }, diagnostics: [] },
    };
  }
  if (command.type === 'project.updateDesignSystem') {
    if (Object.keys(command.payload.patch.severities ?? {}).some(code => !isRuleCode(code))) {
      throw new TypeError('rule.code.unknown');
    }
    const designSystem = { ...project.designSystem, ...structuredClone(command.payload.patch) };
    const next = assertProject({ ...project, designSystem, revision: project.revision + 1 });
    return { project: next,
      patches: [{ op: 'replace', path: ['designSystem'], before: project.designSystem, after: next.designSystem }],
      inversePatches: [{ op: 'replace', path: ['designSystem'], before: next.designSystem, after: project.designSystem }],
      result: { commandId: command.commandId, status: command.dryRun ? 'dry-run' : 'applied', revision: next.revision,
        changedIds: [project.id], patchSummary: { added: 0, updated: 1, removed: 0, iconsAffected: [] }, diagnostics: [] } };
  }
  if (command.type === 'set.applyStyle') {
    const { iconIds, changes } = command.payload;
    const ops = changes.map(change => change.op);
    if (!iconIds.length || new Set(iconIds).size !== iconIds.length || !changes.length
      || new Set(ops).size !== ops.length
      || ops.some(op => op !== 'setStrokePolicy' && op !== 'setCornerPolicy' && op !== 'setPaintPolicy')) {
      throw new TypeError('set.applyStyle.invalid-targets');
    }
    const icons = structuredClone(project.icons);
    const patches: StructuralPatch[] = [];
    const changedIds: UUID[] = [];
    const design = project.designSystem;
    const stroke = ops.includes('setStrokePolicy');
    const corner = ops.includes('setCornerPolicy');
    const paint = ops.includes('setPaintPolicy');
    const defaultPaint: PaintV1 = { kind: 'token', token: design.defaultPaintToken };
    /** The node after every requested change; the original object when nothing changes. */
    const restyle = <T extends Exclude<SceneNodeV1, { type: 'group' | 'instance' }>>(node: T): T => {
      const after = structuredClone(node);
      if (stroke && 'stroke' in after && after.stroke && after.stroke.paint.kind !== 'none') {
        after.stroke = { ...after.stroke, ...design.stroke };
      }
      if (corner && after.type === 'rect' && cornerRadiusNeedsPolicy(design, after)) {
        const radius = expectedCornerRadius(design, after);
        after.rx = radius;
        after.ry = radius;
      }
      if (paint) {
        if ('fill' in after && after.fill && !paintFollowsPolicy(design, after.fill, after.role)) after.fill = defaultPaint;
        if ('stroke' in after && after.stroke && !paintFollowsPolicy(design, after.stroke.paint, after.role)) {
          after.stroke = { ...after.stroke, paint: defaultPaint };
        }
      }
      return canonicalJson(after) === canonicalJson(node) ? node : after;
    };
    for (const iconId of iconIds) {
      const iconIndex = icons.findIndex(icon => icon.id === iconId);
      if (iconIndex < 0) throw new TypeError('icon.not-found');
      const icon = icons[iconIndex]!;
      if (icon.variants.length) throw new TypeError('set.applyStyle.variants-unsupported');
      const visit = (nodes: SceneNodeV1[], path: string[], lockedParent = false): void => {
        for (const [index, node] of nodes.entries()) {
          const nodePath = [...path, String(index)];
          if (node.type === 'instance') throw new TypeError('set.applyStyle.instance-unsupported');
          if (node.type === 'group') {
            visit(node.children, [...nodePath, 'children'], lockedParent || node.locked);
            continue;
          }
          const after = restyle(node);
          if (after === node) continue;
          if (lockedParent || node.locked) throw new TypeError('set.applyStyle.locked');
          nodes[index] = after;
          patches.push({ op: 'replace', path: ['icons', String(iconIndex), ...nodePath], before: node, after });
          changedIds.push(node.id);
        }
      };
      visit(icon.nodes, ['nodes']);
    }
    const next = assertProject({ ...project, icons, revision: project.revision + 1 });
    const inversePatches = patches.map(patch => {
      if (patch.op !== 'replace') throw new TypeError('set.applyStyle.patch.invalid');
      return { op: 'replace' as const, path: patch.path, before: patch.after, after: patch.before };
    }).reverse();
    return { project: next, patches, inversePatches,
      result: { commandId: command.commandId, status: command.dryRun ? 'dry-run' : 'applied', revision: next.revision,
        changedIds: [...iconIds, ...changedIds],
        patchSummary: { added: 0, updated: patches.length, removed: 0, iconsAffected: iconIds }, diagnostics: [] } };
  }
  if (command.type === 'token.upsert' || command.type === 'token.remove') {
    const name = command.type === 'token.upsert' ? command.payload.token.name : command.payload.name;
    const index = project.tokens.findIndex(token => token.name === name);
    if (command.type === 'token.remove' && index < 0) throw new TypeError('token.not-found');
    if (command.type === 'token.remove' && tokenIsUsed(project, name)) throw new TypeError('token.in-use');
    const tokens = structuredClone(project.tokens);
    let patch: StructuralPatch;
    let inversePatch: StructuralPatch;
    let count: { added: number; updated: number; removed: number };
    if (command.type === 'token.remove') {
      const removed = tokens.splice(index, 1)[0]!;
      patch = { op: 'remove', path: ['tokens', String(index)], value: removed };
      inversePatch = { op: 'insert', path: ['tokens', String(index)], value: removed };
      count = { added: 0, updated: 0, removed: 1 };
    } else if (index < 0) {
      tokens.push(structuredClone(command.payload.token));
      patch = { op: 'insert', path: ['tokens', String(tokens.length - 1)], value: command.payload.token };
      inversePatch = { op: 'remove', path: patch.path, value: command.payload.token };
      count = { added: 1, updated: 0, removed: 0 };
    } else {
      const before = tokens[index]!;
      tokens[index] = structuredClone(command.payload.token);
      patch = { op: 'replace', path: ['tokens', String(index)], before, after: command.payload.token };
      inversePatch = { op: 'replace', path: patch.path, before: command.payload.token, after: before };
      count = { added: 0, updated: 1, removed: 0 };
    }
    const next = assertProject({ ...project, tokens, revision: project.revision + 1 });
    return { project: next, patches: [patch], inversePatches: [inversePatch],
      result: { commandId: command.commandId, status: command.dryRun ? 'dry-run' : 'applied', revision: next.revision,
        changedIds: [project.id], patchSummary: { ...count, iconsAffected: [] }, diagnostics: [] } };
  }
  if (command.type === 'exportProfile.upsert' || command.type === 'exportProfile.remove') {
    const profileId = command.type === 'exportProfile.upsert' ? command.payload.profile.id : command.payload.profileId;
    const index = project.exportProfiles.findIndex(profile => profile.id === profileId);
    if (command.type === 'exportProfile.remove' && index < 0) throw new TypeError('export-profile.not-found');
    const profiles = structuredClone(project.exportProfiles);
    let patch: StructuralPatch;
    let inversePatch: StructuralPatch;
    let count: { added: number; updated: number; removed: number };
    if (command.type === 'exportProfile.remove') {
      const removed = profiles.splice(index, 1)[0]!;
      patch = { op: 'remove', path: ['exportProfiles', String(index)], value: removed };
      inversePatch = { op: 'insert', path: patch.path, value: removed };
      count = { added: 0, updated: 0, removed: 1 };
    } else if (index < 0) {
      const profile = structuredClone(command.payload.profile);
      profiles.push(profile);
      patch = { op: 'insert', path: ['exportProfiles', String(profiles.length - 1)], value: profile };
      inversePatch = { op: 'remove', path: patch.path, value: profile };
      count = { added: 1, updated: 0, removed: 0 };
    } else {
      const before = profiles[index]!;
      const after = structuredClone(command.payload.profile);
      profiles[index] = after;
      patch = { op: 'replace', path: ['exportProfiles', String(index)], before, after };
      inversePatch = { op: 'replace', path: patch.path, before: after, after: before };
      count = { added: 0, updated: 1, removed: 0 };
    }
    const next = assertProject({ ...project, exportProfiles: profiles, revision: project.revision + 1 });
    return { project: next, patches: [patch], inversePatches: [inversePatch],
      result: { commandId: command.commandId, status: command.dryRun ? 'dry-run' : 'applied', revision: next.revision,
        changedIds: [profileId], patchSummary: { ...count, iconsAffected: [] }, diagnostics: [] } };
  }
  if (command.type === 'component.instantiate') {
    const { iconId, parentId, index, nodeId, componentId, transform } = command.payload;
    const component = project.components.find(candidate => candidate.id === componentId);
    if (!component) throw new TypeError('component.not-found');
    for (const name of Object.keys(command.payload.arguments)) {
      if (!component.parameters.some(parameter => parameter.name === name)) throw new TypeError('component.instantiate.unknown-argument');
    }
    const node: SceneNodeV1 = { id: nodeId, type: 'instance', componentId, visible: true, locked: false,
      arguments: structuredClone(command.payload.arguments), ...(transform === undefined ? {} : { transform: quantizeMatrix(transform) }) };
    const { confirmsDryRun, expectedRevision, dryRun } = command;
    return applyProjectCommand(project, { commandVersion: '1.0', commandId: command.commandId, projectId: project.id,
      issuedAt: command.issuedAt, actor: command.actor,
      ...(expectedRevision === undefined ? {} : { expectedRevision }), ...(dryRun === undefined ? {} : { dryRun }),
      ...(confirmsDryRun === undefined ? {} : { confirmsDryRun }),
      type: 'node.add', payload: { iconId, index, node, ...(parentId === undefined ? {} : { parentId }) } });
  }
  if (command.type === 'component.add' || command.type === 'component.update' || command.type === 'component.remove') {
    const componentId = command.type === 'component.remove' ? command.payload.componentId : command.payload.component.id;
    const index = project.components.findIndex(component => component.id === componentId);
    if (command.type === 'component.add' && index >= 0) throw new TypeError('component.already-exists');
    if (command.type !== 'component.add' && index < 0) throw new TypeError('component.not-found');
    if (command.type === 'component.remove' && componentIsUsed(project, componentId)) throw new TypeError('component.in-use');
    const components = structuredClone(project.components);
    let patch: StructuralPatch;
    let inversePatch: StructuralPatch;
    let count: { added: number; updated: number; removed: number };
    if (command.type === 'component.add') {
      const component = structuredClone(command.payload.component);
      const path = ['components', String(components.length)];
      components.push(component);
      patch = { op: 'insert', path, value: component };
      inversePatch = { op: 'remove', path, value: component };
      count = { added: 1, updated: 0, removed: 0 };
    } else if (command.type === 'component.remove') {
      const removed = components.splice(index, 1)[0]!;
      const path = ['components', String(index)];
      patch = { op: 'remove', path, value: removed };
      inversePatch = { op: 'insert', path, value: removed };
      count = { added: 0, updated: 0, removed: 1 };
    } else {
      const before = components[index]!;
      const after = structuredClone(command.payload.component);
      components[index] = after;
      const path = ['components', String(index)];
      patch = { op: 'replace', path, before, after };
      inversePatch = { op: 'replace', path, before: after, after: before };
      count = { added: 0, updated: 1, removed: 0 };
    }
    const next = assertProject({ ...project, components, revision: project.revision + 1 });
    return { project: next, patches: [patch], inversePatches: [inversePatch],
      result: { commandId: command.commandId, status: command.dryRun ? 'dry-run' : 'applied', revision: next.revision,
        changedIds: [componentId], patchSummary: { ...count, iconsAffected: [] }, diagnostics: [] } };
  }
  if (command.type === 'icon.addFromRecipe' || command.type === 'icon.applyRecipe') return recipeEdit(project, command);
  if (command.type === 'node.add' || command.type === 'node.update' || command.type === 'node.remove'
    || command.type === 'node.reorder' || command.type === 'node.group'
    || command.type === 'node.ungroup' || command.type === 'selection.transform'
    || command.type === 'selection.transformMany' || command.type === 'path.editSegments'
    || command.type === 'node.boolean' || command.type === 'node.outlineStroke' || command.type === 'node.reshapeFill'
    || command.type === 'source.replaceIcon') {
    const iconIndex = project.icons.findIndex(icon => icon.id === command.payload.iconId);
    if (iconIndex < 0) throw new TypeError('icon.not-found');
    const icon = project.icons[iconIndex]!;
    const icons = structuredClone(project.icons);
    const copy = icons[iconIndex]!;
    let patches: StructuralPatch[];
    let inversePatches: StructuralPatch[];
    let count: { added: number; updated: number; removed: number };
    let changedIds: UUID[];
    if (command.type === 'node.add') {
      const parentPath = command.payload.parentId === undefined ? null : findNodePath(icon, command.payload.parentId);
      if (command.payload.parentId !== undefined && parentPath === null) throw new TypeError('node.parent.not-found');
      if (parentPath && (hasLockedAncestor(icon, parentPath)
        || nodeArrayAt(icon, parentPath.slice(0, -1))[Number(parentPath.at(-1))]!.locked)) {
        throw new TypeError('node.add.locked-parent');
      }
      const containerPath = parentPath === null ? ['nodes'] : [...parentPath, 'children'];
      const container = nodeArrayAt(copy, containerPath);
      const index = command.payload.index;
      if (!Number.isSafeInteger(index) || index < 0 || index > container.length) throw new TypeError('node.index.invalid');
      const node = structuredClone(command.payload.node);
      container.splice(index, 0, node);
      const path = ['icons', String(iconIndex), ...containerPath, String(index)];
      patches = [{ op: 'insert', path, value: node }];
      inversePatches = [{ op: 'remove', path, value: node }];
      count = { added: 1, updated: 0, removed: 0 };
      changedIds = [icon.id, node.id];
    } else if (command.type === 'node.update') {
      const path = findNodePath(icon, command.payload.nodeId);
      if (!path) throw new TypeError('node.not-found');
      if (hasLockedAncestor(icon, path)) throw new TypeError('node.update.locked-parent');
      const container = nodeArrayAt(copy, path.slice(0, -1));
      const index = Number(path.at(-1));
      const before = container[index]!;
      const ops = command.payload.ops;
      if (!ops.length) throw new TypeError('node.update.empty');
      if (new Set(ops.map(op => op.op)).size !== ops.length) throw new TypeError('node.update.duplicate-op');
      if (before.locked && (ops.length !== 1 || ops[0]?.op !== 'setLocked' || ops[0]?.value !== false)) {
        throw new TypeError('node.update.locked');
      }
      const after = structuredClone(before) as unknown as Record<string, unknown>;
      for (const op of ops) {
        if (op.op === 'setFill') {
          if (before.type !== 'rect' && before.type !== 'ellipse'
            && before.type !== 'path' && before.type !== 'polyline') {
            throw new TypeError('node.update.fill.unsupported');
          }
          if (op.fill === null) delete after.fill;
          else after.fill = structuredClone(op.fill);
        } else if (op.op === 'setStroke') {
          if (before.type !== 'line' && before.type !== 'rect' && before.type !== 'ellipse'
            && before.type !== 'path' && before.type !== 'polyline') {
            throw new TypeError('node.update.stroke.unsupported');
          }
          if (op.stroke === null) {
            if (before.type === 'line') throw new TypeError('node.update.stroke.required');
            delete after.stroke;
          } else after.stroke = structuredClone(op.stroke);
        } else if (op.op === 'setVisible') {
          after.visible = op.value;
        } else if (op.op === 'setLocked') {
          after.locked = op.value;
        } else if (op.op === 'setGeometry') {
          const geometry = op.geometry as unknown as Record<string, unknown>;
          if (before.type !== 'rect' && before.type !== 'ellipse' && before.type !== 'line' && before.type !== 'polyline') {
            throw new TypeError('node.update.geometry.unsupported');
          }
          if (geometry.type !== before.type) throw new TypeError('node.update.geometry.type-mismatch');
          if (before.type === 'polyline') {
            const points = geometry.points;
            if (!Array.isArray(points) || points.length < 4 || points.length % 2 !== 0 || points.length > MAX_POLYLINE_VALUES
              || points.some(value => typeof value !== 'number' || !Number.isFinite(value) || quantize(value) !== value)) {
              throw new TypeError('node.update.geometry.invalid');
            }
            after.points = [...points];
            continue;
          }
          for (const key of GEOMETRY_KEYS[before.type]) {
            const value = geometry[key];
            if (typeof value !== 'number' || !Number.isFinite(value) || quantize(value) !== value
              || (POSITIVE_KEYS.has(key) && value <= 0)) throw new TypeError('node.update.geometry.invalid');
            after[key] = value;
          }
        } else if (op.op === 'setTransform') {
          if (op.transform === null) delete after.transform;
          else {
            const matrix = op.transform;
            if (matrix.length !== 6 || matrix.some(value => !Number.isFinite(value))
              || quantizeMatrix(matrix).some((value, offset) => value !== matrix[offset])) {
              throw new TypeError('node.update.transform.invalid');
            }
            after.transform = [...matrix];
          }
        } else if (op.op === 'setOpacity') {
          if (op.opacity === null) delete after.opacity;
          else {
            if (!Number.isFinite(op.opacity) || op.opacity < 0 || op.opacity > 1 || quantize(op.opacity) !== op.opacity) {
              throw new TypeError('node.update.opacity.invalid');
            }
            after.opacity = op.opacity;
          }
        } else if (op.op === 'setArguments') {
          if (before.type !== 'instance') throw new TypeError('node.update.arguments.unsupported');
          after.arguments = structuredClone(op.arguments);
        } else if (op.op === 'setFillRule') {
          if (before.type !== 'path') throw new TypeError('node.update.fill-rule.unsupported');
          if (op.fillRule !== 'nonzero' && op.fillRule !== 'evenodd') throw new TypeError('node.update.fill-rule.invalid');
          after.fillRule = op.fillRule;
        } else {
          if (before.type !== 'rect') throw new TypeError('node.update.corner-radius.unsupported');
          const width = after.width as number;
          const height = after.height as number;
          if (!Number.isFinite(op.radius) || op.radius < 0
            || op.radius > Math.min(width, height) / 2 || quantize(op.radius) !== op.radius) {
            throw new TypeError('node.update.corner-radius.invalid');
          }
          after.rx = op.radius;
          after.ry = op.radius;
        }
      }
      if (before.type === 'rect' && ((after.rx as number) > (after.width as number) / 2
        || (after.ry as number) > (after.height as number) / 2)) {
        throw new TypeError('node.update.corner-radius.invalid');
      }
      container[index] = after as unknown as SceneNodeV1;
      const patchPath = ['icons', String(iconIndex), ...path];
      patches = [{ op: 'replace', path: patchPath, before, after }];
      inversePatches = [{ op: 'replace', path: patchPath, before: after, after: before }];
      count = { added: 0, updated: 1, removed: 0 };
      changedIds = [icon.id, before.id];
    } else if (command.type === 'path.editSegments') {
      const path = findNodePath(icon, command.payload.nodeId);
      if (!path) throw new TypeError('node.not-found');
      if (hasLockedAncestor(icon, path)) throw new TypeError('path.editSegments.locked-parent');
      const container = nodeArrayAt(copy, path.slice(0, -1));
      const index = Number(path.at(-1));
      const before = container[index]!;
      if (before.type !== 'path') throw new TypeError('path.editSegments.not-a-path');
      if (before.locked) throw new TypeError('path.editSegments.locked');
      const after = { ...before, path: applyPathEdits(before.path, command.payload.edits) };
      container[index] = after;
      const patchPath = ['icons', String(iconIndex), ...path];
      patches = [{ op: 'replace', path: patchPath, before, after }];
      inversePatches = [{ op: 'replace', path: patchPath, before: after, after: before }];
      count = { added: 0, updated: 1, removed: 0 };
      changedIds = [icon.id, before.id];
    } else if (command.type === 'node.boolean' || command.type === 'node.outlineStroke' || command.type === 'node.reshapeFill'
      || command.type === 'source.replaceIcon') {
      const edit = command.type === 'node.boolean' ? booleanEdit(icon, copy, iconIndex, command.payload)
        : command.type === 'node.outlineStroke' ? outlineEdit(icon, copy, iconIndex, command.payload)
          : command.type === 'node.reshapeFill' ? reshapeEdit(icon, copy, iconIndex, command.payload)
            : sourceEdit(icon, copy, iconIndex, command.payload);
      patches = edit.patches;
      inversePatches = edit.inversePatches;
      count = edit.count;
      changedIds = edit.changedIds;
    } else if (command.type === 'node.group') {
      const ids = command.payload.nodeIds;
      if (ids.length === 0 || new Set(ids).size !== ids.length) throw new TypeError('node.group.invalid-targets');
      const paths = ids.map(id => {
        const path = findNodePath(icon, id);
        if (!path) throw new TypeError('node.not-found');
        return path;
      });
      if (paths.some(path => hasLockedAncestor(icon, path))) throw new TypeError('node.group.locked-parent');
      const parentPath = paths[0]!.slice(0, -1);
      if (paths.some(path => path.length !== parentPath.length + 1
        || parentPath.some((part, offset) => path[offset] !== part))) {
        throw new TypeError('node.group.not-siblings');
      }
      const container = nodeArrayAt(copy, parentPath);
      const sorted = paths.map(path => Number(path.at(-1))).sort((left, right) => left - right);
      const children = sorted.map(index => container[index]!);
      if (children.some(node => node.locked)) throw new TypeError('node.group.locked');
      const removalPatches = [...sorted].reverse().map(index => {
        const node = container.splice(index, 1)[0]!;
        return { op: 'remove' as const, path: ['icons', String(iconIndex), ...parentPath, String(index)], value: node };
      });
      const index = command.payload.index;
      if (!Number.isSafeInteger(index) || index < 0 || index > container.length) throw new TypeError('node.index.invalid');
      const group: SceneNodeV1 = { id: command.payload.groupId, type: 'group', visible: true, locked: false, children };
      container.splice(index, 0, group);
      const insertPath = ['icons', String(iconIndex), ...parentPath, String(index)];
      patches = [...removalPatches, { op: 'insert', path: insertPath, value: group }];
      inversePatches = [{ op: 'remove', path: insertPath, value: group },
        ...sorted.map((originalIndex, offset) => ({ op: 'insert' as const,
          path: ['icons', String(iconIndex), ...parentPath, String(originalIndex)], value: children[offset]! }))];
      count = { added: 1, updated: children.length, removed: 0 };
      changedIds = [icon.id, group.id, ...children.map(node => node.id)];
    } else if (command.type === 'node.ungroup') {
      const path = findNodePath(icon, command.payload.groupId);
      if (!path) throw new TypeError('node.not-found');
      if (hasLockedAncestor(icon, path)) throw new TypeError('node.ungroup.locked-parent');
      const container = nodeArrayAt(copy, path.slice(0, -1));
      const index = Number(path.at(-1));
      const group = container[index]!;
      if (group.type !== 'group' || !group.visible || group.locked || group.transform !== undefined
        || group.opacity !== undefined || group.role !== undefined || group.name !== undefined) {
        throw new TypeError('node.ungroup.non-neutral');
      }
      if (icon.variants.some(variant => variant.overrides.some(override => override.nodeId === group.id))) {
        throw new TypeError('node.group.in-use');
      }
      container.splice(index, 1);
      const removePath = ['icons', String(iconIndex), ...path];
      const insertPatches = group.children.map((child, offset) => {
        container.splice(index + offset, 0, child);
        return { op: 'insert' as const, path: ['icons', String(iconIndex), ...path.slice(0, -1), String(index + offset)], value: child };
      });
      patches = [{ op: 'remove', path: removePath, value: group }, ...insertPatches];
      inversePatches = [...insertPatches].reverse().map(patch => ({ op: 'remove' as const,
        path: patch.path, value: patch.value }));
      inversePatches.push({ op: 'insert', path: removePath, value: group });
      count = { added: 0, updated: group.children.length, removed: 1 };
      changedIds = [icon.id, group.id, ...group.children.map(node => node.id)];
    } else if (command.type === 'node.reorder') {
      const sourcePath = findNodePath(icon, command.payload.nodeId);
      if (!sourcePath) throw new TypeError('node.not-found');
      if (hasLockedAncestor(icon, sourcePath)) throw new TypeError('node.reorder.locked-parent');
      const parentPath = command.payload.parentId === undefined ? null : findNodePath(icon, command.payload.parentId);
      if (command.payload.parentId !== undefined && !parentPath) throw new TypeError('node.parent.not-found');
      if (parentPath && (hasLockedAncestor(icon, parentPath)
        || nodeArrayAt(icon, parentPath.slice(0, -1))[Number(parentPath.at(-1))]!.locked)) {
        throw new TypeError('node.reorder.locked-parent');
      }
      if (parentPath && sourcePath.length <= parentPath.length
        && sourcePath.every((part, offset) => part === parentPath[offset])) {
        throw new TypeError('node.reorder.invalid-parent');
      }
      const source = nodeArrayAt(copy, sourcePath.slice(0, -1));
      if (source[Number(sourcePath.at(-1))]!.locked) throw new TypeError('node.reorder.locked');
      const removed = source.splice(Number(sourcePath.at(-1)), 1)[0]!;
      const destinationParentPath = command.payload.parentId === undefined ? null
        : findNodePath(copy, command.payload.parentId);
      if (command.payload.parentId !== undefined && !destinationParentPath) throw new TypeError('node.parent.not-found');
      const destinationPath = destinationParentPath === null ? ['nodes'] : [...destinationParentPath, 'children'];
      const destination = nodeArrayAt(copy, destinationPath);
      const index = command.payload.index;
      if (!Number.isSafeInteger(index) || index < 0 || index > destination.length) throw new TypeError('node.index.invalid');
      destination.splice(index, 0, removed);
      const removePath = ['icons', String(iconIndex), ...sourcePath];
      const insertPath = ['icons', String(iconIndex), ...destinationPath, String(index)];
      patches = [{ op: 'remove', path: removePath, value: removed },
        { op: 'insert', path: insertPath, value: removed }];
      inversePatches = [{ op: 'remove', path: insertPath, value: removed },
        { op: 'insert', path: removePath, value: removed }];
      count = { added: 0, updated: 1, removed: 0 };
      changedIds = [icon.id, removed.id];
    } else if (command.type === 'selection.transform' || command.type === 'selection.transformMany') {
      const transforms = command.type === 'selection.transform'
        ? command.payload.nodeIds.map(nodeId => ({ nodeId, matrix: command.payload.matrix }))
        : command.payload.transforms;
      const ids = transforms.map(entry => entry.nodeId);
      if (ids.length === 0 || new Set(ids).size !== ids.length) throw new TypeError('selection.invalid-targets');
      for (const { matrix } of transforms) {
        if (matrix.length !== 6 || matrix.some(value => !Number.isFinite(value))) throw new TypeError('selection.matrix.invalid');
        const normalized = quantizeMatrix(matrix);
        if (matrix.some((value, offset) => value !== normalized[offset])) throw new TypeError('selection.matrix.invalid');
      }
      const paths = ids.map(id => {
        const path = findNodePath(icon, id);
        if (!path) throw new TypeError('node.not-found');
        return path;
      });
      if (paths.some(path => hasLockedAncestor(icon, path))) throw new TypeError('selection.transform.locked-parent');
      if (paths.some(path => nodeArrayAt(copy, path.slice(0, -1))[Number(path.at(-1))]!.locked)) {
        throw new TypeError('selection.transform.locked');
      }
      if (paths.some((path, index) => paths.some((other, otherIndex) => index !== otherIndex
        && path.length < other.length && path.every((part, offset) => part === other[offset])))) {
        throw new TypeError('selection.overlap');
      }
      const transformPatches = paths.map((path, offset) => {
        const container = nodeArrayAt(copy, path.slice(0, -1));
        const index = Number(path.at(-1));
        const before = container[index]!;
        const [a, b, c, d, e, f] = transforms[offset]!.matrix;
        const [g, h, i, j, k, l] = before.transform ?? [1, 0, 0, 1, 0, 0];
        const transform = quantizeMatrix([a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j,
          a * k + c * l + e, b * k + d * l + f]);
        const after = { ...before, transform };
        container[index] = after;
        return { op: 'replace' as const, path: ['icons', String(iconIndex), ...path], before, after };
      });
      patches = transformPatches;
      inversePatches = transformPatches.map(patch => ({ op: 'replace' as const, path: patch.path,
        before: patch.after, after: patch.before })).reverse();
      count = { added: 0, updated: ids.length, removed: 0 };
      changedIds = [icon.id, ...ids];
    } else {
      const ids = command.payload.nodeIds;
      if (ids.length === 0 || new Set(ids).size !== ids.length) throw new TypeError('node.remove.invalid-targets');
      const paths = ids.map(id => {
        const path = findNodePath(icon, id);
        if (!path) throw new TypeError('node.not-found');
        return path;
      });
      if (paths.some(path => hasLockedAncestor(icon, path))) throw new TypeError('node.remove.locked-parent');
      if (paths.some(path => nodeArrayAt(copy, path.slice(0, -1))[Number(path.at(-1))]!.locked)) {
        throw new TypeError('node.remove.locked');
      }
      if (paths.some((path, index) => paths.some((other, otherIndex) => index !== otherIndex
        && path.length < other.length && path.every((part, offset) => part === other[offset])))) {
        throw new TypeError('node.remove.overlap');
      }
      paths.sort(removalOrder);
      const removalPatches = paths.map(path => {
        const container = nodeArrayAt(copy, path.slice(0, -1));
        const index = Number(path.at(-1));
        const removed = container.splice(index, 1)[0]!;
        return { op: 'remove' as const, path: ['icons', String(iconIndex), ...path], value: removed };
      });
      patches = removalPatches;
      inversePatches = removalPatches.map(patch => ({ op: 'insert' as const, path: patch.path, value: patch.value })).reverse();
      count = { added: 0, updated: 0, removed: paths.length };
      changedIds = [icon.id, ...ids];
    }
    const next = assertProject({ ...project, icons, revision: project.revision + 1 });
    return { project: next, patches, inversePatches,
      result: { commandId: command.commandId, status: command.dryRun ? 'dry-run' : 'applied', revision: next.revision,
        changedIds, patchSummary: { ...count, iconsAffected: [icon.id] }, diagnostics: [] } };
  }
  if (command.type === 'variant.add' || command.type === 'variant.update' || command.type === 'variant.remove') {
    const iconIndex = project.icons.findIndex(icon => icon.id === command.payload.iconId);
    if (iconIndex < 0) throw new TypeError('icon.not-found');
    const icon = project.icons[iconIndex]!;
    const variantId = command.type === 'variant.remove' ? command.payload.variantId : command.payload.variant.id;
    const variantIndex = icon.variants.findIndex(variant => variant.id === variantId);
    if (command.type === 'variant.add' && variantIndex >= 0) throw new TypeError('variant.already-exists');
    if (command.type !== 'variant.add' && variantIndex < 0) throw new TypeError('variant.not-found');
    const icons = structuredClone(project.icons);
    const variants = icons[iconIndex]!.variants;
    let patch: StructuralPatch;
    let inversePatch: StructuralPatch;
    let count: { added: number; updated: number; removed: number };
    if (command.type === 'variant.add') {
      const variant = structuredClone(command.payload.variant);
      const path = ['icons', String(iconIndex), 'variants', String(variants.length)];
      variants.push(variant);
      patch = { op: 'insert', path, value: variant };
      inversePatch = { op: 'remove', path, value: variant };
      count = { added: 1, updated: 0, removed: 0 };
    } else if (command.type === 'variant.remove') {
      const removed = variants.splice(variantIndex, 1)[0]!;
      const path = ['icons', String(iconIndex), 'variants', String(variantIndex)];
      patch = { op: 'remove', path, value: removed };
      inversePatch = { op: 'insert', path, value: removed };
      count = { added: 0, updated: 0, removed: 1 };
    } else {
      const before = variants[variantIndex]!;
      const after = structuredClone(command.payload.variant);
      variants[variantIndex] = after;
      const path = ['icons', String(iconIndex), 'variants', String(variantIndex)];
      patch = { op: 'replace', path, before, after };
      inversePatch = { op: 'replace', path, before: after, after: before };
      count = { added: 0, updated: 1, removed: 0 };
    }
    const next = assertProject({ ...project, icons, revision: project.revision + 1 });
    return { project: next, patches: [patch], inversePatches: [inversePatch],
      result: { commandId: command.commandId, status: command.dryRun ? 'dry-run' : 'applied', revision: next.revision,
        changedIds: [icon.id, variantId], patchSummary: { ...count, iconsAffected: [icon.id] }, diagnostics: [] } };
  }
  let icons: IconV1[];
  let count: { added: number; updated: number; removed: number };
  let iconId: UUID;
  let patches: StructuralPatch[];
  let inversePatches: StructuralPatch[];
  if (command.type === 'icon.add') {
    iconId = command.payload.icon.id;
    const path = ['icons', String(project.icons.length)];
    icons = [...project.icons, structuredClone(command.payload.icon)];
    count = { added: 1, updated: 0, removed: 0 };
    patches = [{ op: 'insert', path, value: command.payload.icon }];
    inversePatches = [{ op: 'remove', path, value: command.payload.icon }];
  } else {
    iconId = command.payload.iconId;
    const index = project.icons.findIndex(icon => icon.id === iconId);
    if (index < 0) throw new TypeError('icon.not-found');
    icons = structuredClone(project.icons);
    if (command.type === 'icon.remove') {
      const removed = icons[index]!;
      icons.splice(index, 1);
      count = { added: 0, updated: 0, removed: 1 };
      const path = ['icons', String(index)];
      patches = [{ op: 'remove', path, value: removed }];
      inversePatches = [{ op: 'insert', path, value: removed }];
    } else if (command.type === 'icon.duplicate') {
      const copy = duplicateIcon(project, project.icons[index]!, command.payload.newIconId, command.payload.idMap);
      iconId = copy.id;
      const path = ['icons', String(icons.length)];
      icons.push(copy);
      count = { added: 1, updated: 0, removed: 0 };
      patches = [{ op: 'insert', path, value: copy }];
      inversePatches = [{ op: 'remove', path, value: copy }];
    } else if (command.type === 'icon.updateMetadata') {
      const patch = command.payload.patch;
      if (Object.keys(patch).length === 0) throw new TypeError('icon.metadata.empty-patch');
      const path = ['icons', String(index)];
      patches = [];
      inversePatches = [];
      for (const field of ['aliases', 'tags', 'accessibility'] as const) {
        if (!Object.hasOwn(patch, field)) continue;
        const before = icons[index]![field];
        const after = structuredClone(patch[field]);
        icons[index] = { ...icons[index]!, [field]: after } as IconV1;
        patches.push({ op: 'replace', path: [...path, field], before, after });
        inversePatches.push({ op: 'replace', path: [...path, field], before: after, after: before });
      }
      if (Object.hasOwn(patch, 'ruleOverrides')) {
        // Per-icon rule severities; `off` dismisses a finding on this icon (for example rule.import-converted).
        const after = structuredClone(patch.ruleOverrides);
        if (!after || Object.keys(after).some(code => !isRuleCode(code))) throw new TypeError('rule.code.unknown');
        const before = icons[index]!.ruleOverrides;
        icons[index] = { ...icons[index]!, ruleOverrides: after };
        if (before === undefined) {
          patches.push({ op: 'insert', path: [...path, 'ruleOverrides'], value: after });
          inversePatches.push({ op: 'remove', path: [...path, 'ruleOverrides'], value: after });
        } else {
          patches.push({ op: 'replace', path: [...path, 'ruleOverrides'], before, after });
          inversePatches.push({ op: 'replace', path: [...path, 'ruleOverrides'], before: after, after: before });
        }
      }
      for (const field of ['font', 'motion', 'done'] as const) {
        if (!Object.hasOwn(patch, field)) continue;
        if (patch[field] === undefined) throw new TypeError(`icon.${field}.invalid`);
        const before = icons[index]![field];
        if (patch[field] === null) {
          if (before === undefined) throw new TypeError(`icon.${field}.not-set`);
          const { [field]: _removed, ...without } = icons[index]!;
          icons[index] = without as IconV1;
          patches.push({ op: 'remove', path: [...path, field], value: before });
          inversePatches.push({ op: 'insert', path: [...path, field], value: before });
        } else if (before === undefined) {
          const after = structuredClone(patch[field]);
          icons[index] = { ...icons[index]!, [field]: after } as IconV1;
          patches.push({ op: 'insert', path: [...path, field], value: after });
          inversePatches.push({ op: 'remove', path: [...path, field], value: after });
        } else {
          const after = structuredClone(patch[field]);
          icons[index] = { ...icons[index]!, [field]: after } as IconV1;
          patches.push({ op: 'replace', path: [...path, field], before, after });
          inversePatches.push({ op: 'replace', path: [...path, field], before: after, after: before });
        }
      }
      count = { added: 0, updated: 1, removed: 0 };
    } else {
      const before = icons[index]!.name;
      icons[index] = { ...icons[index]!, name: command.payload.name };
      count = { added: 0, updated: 1, removed: 0 };
      const path = ['icons', String(index), 'name'];
      patches = [{ op: 'replace', path, before, after: command.payload.name }];
      inversePatches = [{ op: 'replace', path, before: command.payload.name, after: before }];
    }
  }
  const next = assertProject({ ...project, icons, revision: project.revision + 1 });
  return {
    project: next,
    patches,
    inversePatches,
    result: { commandId: command.commandId, status: command.dryRun ? 'dry-run' : 'applied', revision: next.revision,
      changedIds: [iconId], patchSummary: { ...count, iconsAffected: [iconId] }, diagnostics: [] },
  };
}
