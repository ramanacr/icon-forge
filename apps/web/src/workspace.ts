import { ProjectDispatcher, type CommandResult } from '@iconforge/application';
import { applyProjectCommand, defaultDesignSystem, MAX_RESHAPE_DISTANCE, storedRecipe, type CommandEnvelopeV1, type ReshapeOpV1, type IconGridPreset, type ImportDiagnosticV1, type NodeUpdateOp, type PathSegmentEditV1, type StyleChange } from '@iconforge/commands';
import { compileSpriteProfile, compileSvgProfile } from '@iconforge/compiler-core';
import { PathEditGesture, SelectionModel, TransformGesture, movePointEdits, pathPoint, type PathPointRef } from '@iconforge/editor-core';
import { booleanOperand, gridGuides, nodeGeometryBounds, snapPointToGrid, strokePathOf, type BooleanOp } from '@iconforge/geometry';
import { prepareSvgImportInWorker } from '@iconforge/import-svg';
import { DexieProjectRepository, ProjectWriteLock, downloadArchiveBytes, downloadBuildArchive, downloadProjectFile, openProjectArchive, readStorageDurability,
  requestPersistentStorage, pickProjectFileHandle, pickProjectFileToOpen, saveProjectFile, type StorageDurability, type WritableProjectHandle } from '@iconforge/persistence';
import { nameTracedLayers, quantize, quantizeMatrix, type ComponentV1, type IconMotionV1, type IconV1, type MatrixV1, type ParamValueV1, type ProjectV1, type ProvenanceRecordV1, type SceneNodeV1, type TracedFromV1, type VariantV1 } from '@iconforge/project-model';
import { evaluateIconRules, proposeRuleFix, type RuleDiagnostic } from '@iconforge/rules';
import type { DrawEdit } from './draw-model.js';
import { neighbourAfterRemove, normalizeIconName, renameProblem } from './icon-actions.js';
import { loadStarterLibrary, starterSvg, type StarterIconName } from './starter-library.js';
import { previewBatchInWorker } from './batch-preview.js';
import { assertComponentRenders, cloneWithFreshIds, findNode, overridesForEdit, slugName, unboundParameters, variantScene } from './components-model.js';
import { compileInWorker } from './compiler-client.js';
import { fontOptionsOf, fontProfileFor, fontProfileOf, type FontOptions, type IconFont } from './font-lab-model.js';
import { endedUncleanly, exitMarker, SESSION_PREFIX } from './session-marker.js';
import { planExportWith, type ExportAdvanced, type ExportPlan, type ExportTarget } from './export-wizard.js';

const POINTER = 'iconforge:last-project';
/** Expert mode is a per-project UI preference kept outside the document, so switching never changes project bytes. */
const MODE_PREFIX = 'iconforge:mode:';
const READ_ONLY_STATUS = 'Read-only (open in another tab)';
const RECENT_LIMIT = 12;

export interface RecentProject { id: string; name: string; icons: number }
export interface StartStyle { style: 'outline' | 'filled' | 'duotone'; strokeWidth: number; cornerRadius: number }

function sessionMarker(projectId: string, value: string): void {
  try { localStorage.setItem(SESSION_PREFIX + projectId, value); } catch { /* best effort */ }
}

export type BatchKind = 'stroke' | 'consistent';

/** `stroke` copies only the set stroke policy; `consistent` also normalizes corner radius and default paint. */
export const BATCH_CHANGES: Record<BatchKind, StyleChange[]> = {
  stroke: [{ op: 'setStrokePolicy' }],
  consistent: [{ op: 'setStrokePolicy' }, { op: 'setCornerPolicy' }, { op: 'setPaintPolicy' }],
};

export interface BatchStylePreview {
  kind: BatchKind;
  /** The subset was chosen by the user in the set overview (not derived from rejected icons). */
  selected: boolean;
  revision: number;
  commandId: string;
  iconIds: string[];
  changes: { iconName: string; nodeName: string; before: string; after: string }[];
  icons: { iconName: string; before: string; after: string }[];
  notApplicable: { iconName: string; reason: string }[];
  /** The requested set was rejected as a whole (SC §7); `eligibleIconIds` may be proposed separately. */
  rejected: boolean;
  /** True when this preview covers an explicitly chosen subset rather than the whole set. */
  subset: boolean;
  eligibleIconIds: string[];
}

/** The evaluated recipe (`@iconforge/recipes` `evaluateRecipe`) and where it goes; the workspace never imports the evaluator. */
export interface RecipeSpec {
  target: { kind: 'create'; iconId: string; recipeId: string; name: string } | { kind: 'update'; iconId: string; recipeId: string };
  recipe: Record<string, unknown>;
  viewBox: IconV1['viewBox'];
  nodes: SceneNodeV1[];
}
export interface RecipeConfirmation { commandId: string; revision: number }

export function uuidV7(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let time = Date.now();
  for (let index = 5; index >= 0; index--) { bytes[index] = time & 255; time = Math.floor(time / 256); }
  bytes[6] = (bytes[6]! & 15) | 0x70;
  bytes[8] = (bytes[8]! & 63) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Browser boundary for journalled edits. The project pointer is only a convenience; IndexedDB is canonical. */
export class BrowserWorkspace {
  private readonly repository = new DexieProjectRepository('iconforge-web-v1');
  private dispatcher = new ProjectDispatcher();
  private lock: ProjectWriteLock | null = null;
  private unsubscribeMode: (() => void) | null = null;
  private pendingSave: Promise<void> | null = null;
  private fileHandle: WritableProjectHandle | null = null;
  private fileSavedProjectId: string | null = null;
  private fileSavedRevision: number | null = null;
  /** Project opened from a file as a copy; it has no file handle until the first Save to file. */
  private unboundCopyId: string | null = null;
  private compaction: Promise<void> | null = null;
  private idleCompaction: ReturnType<typeof setTimeout> | null = null;
  private drag: TransformGesture | null = null;
  private pathDrag: { gesture: PathEditGesture; ref: PathPointRef } | null = null;
  /** The node or handle chosen in Expert path editing; cleared when the selected path changes shape or identity. */
  pathPoint: PathPointRef | null = null;
  private recovery: { kind: 'journal' | 'checkpoint'; projectId: string; storedRevision: number; validLength: number } | null = null;
  readonly selection = new SelectionModel();
  currentIconId: string | null = null;
  editingVariantId: string | null = null;
  saveStatus = '';
  /** Informational one-off message (restored, recovered). Never replaces the save-state chip. */
  notice = '';
  /** Changes replayed from the journal after the previous session ended without a clean exit. */
  recoveredChanges: { count: number; items: string[] } | null = null;
  error = '';
  storageDurability: StorageDurability | null = null;
  onChanged: (() => void) | null = null;

  private savedStatus(): string {
    if (this.project && this.project.id === this.unboundCopyId) return 'Opened as a copy, not saved to a file yet';
    return this.project?.id === this.fileSavedProjectId && this.project.revision === this.fileSavedRevision
      ? 'Saved to file' : 'Saved in browser only';
  }

  get project(): ProjectV1 | null { return this.dispatcher.project; }
  get writable(): boolean { return this.lock?.mode === 'writer'; }
  get icon(): IconV1 | null { return this.project?.icons.find(icon => icon.id === this.currentIconId) ?? null; }
  get canExportSprite(): boolean { return Boolean(this.project?.exportProfiles.some(profile => profile.name === 'web-sprite' && profile.target === 'sprite')); }
  get hasUnsavedFileChanges(): boolean {
    return Boolean(this.project && (this.project.id !== this.fileSavedProjectId
      || this.project.revision !== this.fileSavedRevision));
  }
  get preview() { return this.drag?.preview; }
  get pathPreview() { return this.pathDrag?.gesture.preview; }
  get selectedPath(): Extract<SceneNodeV1, { type: 'path' }> | null {
    if (this.activeVariant) return null;
    const node = this.selectedNode;
    return node?.type === 'path' ? node : null;
  }
  get needsRecovery(): boolean { return this.recovery !== null; }
  get checkpointRecovery(): boolean { return this.recovery?.kind === 'checkpoint'; }
  get guides() { return this.icon ? gridGuides(this.icon.viewBox, [1, 1]) : null; }
  get ruleFindings(): (RuleDiagnostic & { fixable: boolean; fixReason?: string; dismiss?: true })[] {
    const project = this.project;
    const icon = this.icon;
    const writable = this.writable;
    // A finding without a Fix button always carries a one-line reason (the rule's, or that the project is read-only).
    return project && icon ? evaluateIconRules(project, icon).map(({ diagnostic, fix, fixReason, dismiss }) => ({ ...diagnostic,
      fixable: writable && fix !== null, ...(dismiss ? { dismiss } : {}),
      ...(fix !== null && writable ? {} : { fixReason: fix !== null ? 'The project is read-only, so fixes are off.' : fixReason ?? 'No automatic fix for this one.' }) })) : [];
  }
  /** The variant being edited on the open icon, or null. Edits then become variant overrides, never base-icon changes. */
  get activeVariant(): VariantV1 | null {
    const variant = this.editingVariantId ? this.icon?.variants.find(candidate => candidate.id === this.editingVariantId) ?? null : null;
    if (!variant) this.editingVariantId = null;
    return variant;
  }
  /** What the canvas draws: the project and icon, or while a variant is edited a copy whose icon is that variant's scene. */
  get display(): { project: ProjectV1; icon: IconV1 } | null {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon) return null;
    const variant = this.activeVariant;
    if (!variant) return { project, icon };
    const shown: IconV1 = { ...icon, nodes: variantScene(icon, variant.id), variants: [] };
    return { project: { ...project, icons: project.icons.map(candidate => candidate.id === icon.id ? shown : candidate) }, icon: shown };
  }
  get selectedNode(): SceneNodeV1 | null {
    const selectedIds = this.selection.snapshot.nodeIds;
    if (selectedIds.length !== 1) return null;
    const icon = this.icon;
    if (icon && this.activeVariant) return findNode(variantScene(icon, this.editingVariantId), selectedIds[0]!);
    const find = (nodes: SceneNodeV1[]): SceneNodeV1 | null => {
      for (const node of nodes) {
        if (node.id === selectedIds[0]) return node;
        if (node.type === 'group') {
          const nested = find(node.children);
          if (nested) return nested;
        }
      }
      return null;
    };
    return find(this.icon?.nodes ?? []);
  }
  get position(): [number, number] | null {
    const node = this.selectedNode;
    return node ? [node.transform?.[4] ?? 0, node.transform?.[5] ?? 0] : null;
  }
  get canUngroupSelection(): boolean {
    const node = this.selectedNode;
    if (!node || node.type !== 'group' || !node.visible || node.locked
      || node.transform !== undefined || node.opacity !== undefined
      || node.role !== undefined || node.name !== undefined) return false;
    return !this.icon?.variants.some(variant => variant.overrides.some(override => override.nodeId === node.id));
  }
  get canLayoutSelection(): boolean {
    const ids = this.selection.snapshot.nodeIds;
    const nodes = this.icon?.nodes ?? [];
    return ids.length >= 2 && ids.every(id => nodes.some(node => node.id === id && node.visible && !node.locked));
  }
  get styleableSelection(): boolean {
    const node = this.selectedNode;
    return Boolean(node && !node.locked && (node.type === 'rect' || node.type === 'ellipse'
      || node.type === 'path' || node.type === 'polyline'));
  }
  get fillColor(): string {
    const node = this.selectedNode;
    return node && 'fill' in node && node.fill?.kind === 'color' ? node.fill.value : '#000000';
  }
  get strokeWidth(): number | null {
    const node = this.selectedNode;
    return node && 'stroke' in node && node.stroke ? node.stroke.width : null;
  }
  get cornerRadius(): number | null {
    const node = this.selectedNode;
    return node?.type === 'rect' && !node.locked ? node.rx : null;
  }

  private base(projectId: string) {
    return { commandVersion: '1.0' as const, commandId: uuidV7(), projectId,
      expectedRevision: this.dispatcher.revision, issuedAt: new Date().toISOString(), actor: { kind: 'user' as const } };
  }

  private async openLock(projectId: string): Promise<void> {
    this.unsubscribeMode?.();
    await this.lock?.close();
    this.lock = await ProjectWriteLock.open(projectId, async () => {
      await this.pendingSave;
      await this.compaction;
    });
    this.unsubscribeMode = this.lock.onModeChange(mode => {
      if (!this.recovery) this.saveStatus = mode === 'writer' ? this.savedStatus() : READ_ONLY_STATUS;
      this.onChanged?.();
    });
  }

  private pageHide: (() => void) | null = null;
  private pageShow: ((event: PageTransitionEvent) => void) | null = null;
  private watchPageHide(projectId: string): void {
    if (this.pageHide) window.removeEventListener('pagehide', this.pageHide);
    if (this.pageShow) window.removeEventListener('pageshow', this.pageShow);
    // An orderly exit is always recorded, with the revision a still-pending save will reach (see session-marker.ts).
    this.pageHide = () => { if (this.writable) sessionMarker(projectId, exitMarker(this.pendingSave ? this.dispatcher.revision : null)); };
    window.addEventListener('pagehide', this.pageHide);
    // A page restored from the back/forward cache is live again after its pagehide wrote the exit marker.
    this.pageShow = (event: PageTransitionEvent) => { if (event.persisted && this.writable) sessionMarker(projectId, 'open'); };
    window.addEventListener('pageshow', this.pageShow);
  }

  dismissRecovered(): void { this.recoveredChanges = null; }

  /** Recent local projects for the home screen (name and icon count only). */
  async listProjects(): Promise<RecentProject[]> {
    const ids = (await this.repository.ids()).slice(0, 60);
    const found: RecentProject[] = [];
    for (const id of ids) {
      const row = await this.repository.load(id);
      if (!row) continue;
      try {
        const project = ProjectDispatcher.replay(row.snapshot, row.journal, row.checkpoint).project;
        if (project) found.push({ id, name: project.name, icons: project.icons.length });
      } catch { /* damaged rows are reachable only through the recovery flow */ }
    }
    found.sort((left, right) => (left.id === localStorage.getItem(POINTER) ? -1 : right.id === localStorage.getItem(POINTER) ? 1 : 0)
      || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    return found.slice(0, RECENT_LIMIT);
  }

  async openProject(id: string): Promise<void> {
    await this.pendingSave;
    const row = await this.repository.load(id);
    if (!row) throw new TypeError('Project not found');
    this.fileHandle = null;
    this.fileSavedProjectId = null;
    this.fileSavedRevision = null;
    this.selection.clear();
    this.currentIconId = null;
    this.storageDurability = null;
    this.notice = '';
    await this.openLock(id);
    localStorage.setItem(POINTER, id);
    this.loadRow(row);
    void this.refreshStorageDurability(id, false);
    this.onChanged?.();
  }

  async openLast(): Promise<void> {
    const id = localStorage.getItem(POINTER);
    if (!id) return;
    const row = await this.repository.load(id);
    if (!row) { localStorage.removeItem(POINTER); return; }
    await this.openLock(id);
    this.loadRow(row);
    void this.refreshStorageDurability(id, false);
  }

  private async refreshStorageDurability(projectId: string, request: boolean): Promise<void> {
    const status = request ? await requestPersistentStorage() : await readStorageDurability();
    if (this.project?.id === projectId) {
      this.storageDurability = status;
      this.onChanged?.();
    }
  }

  private loadRow(row: NonNullable<Awaited<ReturnType<DexieProjectRepository['load']>>>): void {
    try {
      this.dispatcher = ProjectDispatcher.replay(row.snapshot, row.journal, row.checkpoint);
    } catch (error) {
      if (!(error instanceof TypeError) || error.message !== 'checkpoint.invalid') throw error;
      const salvaged = ProjectDispatcher.salvage(row.snapshot, row.journal);
      this.dispatcher = new ProjectDispatcher(salvaged.project);
      this.recovery = { kind: 'checkpoint', projectId: row.id, storedRevision: row.revision,
        validLength: salvaged.validLength };
      this.currentIconId = this.project?.icons.find(icon => icon.id === this.currentIconId)?.id
        ?? this.project?.icons[0]?.id ?? null;
      if (this.project) this.selection.reconcile(this.project);
      this.error = salvaged.corruptTail
        ? 'Saved history and journal tail are damaged. Valid edits are shown read only. Download recovery data, then recover as copy. The original stays stored; undo history starts fresh.'
        : 'Saved history is damaged. All journal edits are shown read only. Download recovery data, then recover as copy. The original stays stored; undo history starts fresh.';
      this.saveStatus = 'Recovery needed';
      return;
    }
    this.currentIconId = this.project?.icons.find(icon => icon.id === this.currentIconId)?.id
      ?? this.project?.icons[0]?.id ?? null;
    if (this.project) this.selection.reconcile(this.project);
    if (this.dispatcher.recoveryDiagnostics.length) {
      this.recovery = { kind: 'journal', projectId: row.id, storedRevision: row.revision,
        validLength: this.dispatcher.revision - (row.snapshot?.revision ?? 0) };
      this.error = 'A damaged journal tail was found. Recover valid edits to continue.';
      this.saveStatus = 'Recovery needed';
      return;
    }
    this.recovery = null;
    this.error = '';
    this.saveStatus = this.writable ? this.savedStatus() : READ_ONLY_STATUS;
    this.recoveredChanges = null;
    if (this.writable) {
      // The single-writer lock proves no other tab is live. A marker still saying "open" means the previous
      // session never reached pagehide, so its uncompacted journal entries are crash-recovered changes.
      let previous: string | null = null;
      try { previous = localStorage.getItem(SESSION_PREFIX + row.id); } catch { /* ignore */ }
      const journal = this.dispatcher.journal;
      if (endedUncleanly(previous, row.revision) && journal.length) {
        this.recoveredChanges = { count: journal.length, items: journal.map(entry => entry.command.type) };
      }
      sessionMarker(row.id, 'open');
      this.watchPageHide(row.id);
    }
    if (this.writable && this.dispatcher.journalLength) void this.scheduleCompaction(row.id);
  }

  private async scheduleCompaction(projectId: string): Promise<void> {
    if (this.idleCompaction) clearTimeout(this.idleCompaction);
    this.idleCompaction = null;
    if (this.dispatcher.journalLength === 0) return;
    if (this.dispatcher.journalLength >= 200) { await this.compactJournal(projectId); return; }
    this.idleCompaction = setTimeout(() => {
      this.idleCompaction = null;
      void this.compactJournal(projectId);
    }, 30_000);
  }

  private async compactJournal(projectId: string): Promise<void> {
    if (this.compaction) { await this.compaction; return; }
    const snapshot = this.dispatcher.project;
    if (!snapshot || snapshot.id !== projectId || !this.writable || this.recovery
      || this.dispatcher.journalLength === 0) return;
    const checkpoint = this.dispatcher.checkpoint();
    const work = (async (): Promise<void> => {
      try {
        await this.repository.compact(projectId, snapshot.revision, snapshot, checkpoint);
        if (this.dispatcher.revision === snapshot.revision && this.project?.id === projectId) {
          this.dispatcher = ProjectDispatcher.replay(snapshot, [], checkpoint);
        }
      } catch { /* The committed journal remains authoritative; retry after the next edit. */ }
    })();
    this.compaction = work;
    try { await work; }
    finally { if (this.compaction === work) this.compaction = null; }
  }

  async refreshReadonly(): Promise<void> {
    if (this.writable) return;
    const id = localStorage.getItem(POINTER);
    if (!id) return;
    const row = await this.repository.load(id);
    if (row) this.loadRow(row);
  }

  async takeOver(): Promise<void> {
    if (!this.lock || !(await this.lock.takeOver())) throw new TypeError('Could not take over editing');
    const id = localStorage.getItem(POINTER);
    const row = id ? await this.repository.load(id) : null;
    if (row) this.loadRow(row);
  }

  async recover(): Promise<void> {
    const damaged = this.recovery;
    if (!damaged || !this.writable) throw new TypeError('Recovery requires the editing lock');
    if (damaged.kind === 'checkpoint') {
      const source = this.project;
      if (!source) throw new TypeError('No valid project to recover');
      const latest = await this.repository.load(damaged.projectId);
      if (!latest || latest.revision !== damaged.storedRevision) throw new TypeError('revision.conflict');
      const copy = { ...source, id: uuidV7() };
      await this.repository.insertSnapshot(copy);
      this.fileHandle = null;
      this.fileSavedProjectId = null;
      this.fileSavedRevision = null;
      await this.openLock(copy.id);
      localStorage.setItem(POINTER, copy.id);
      this.loadRow((await this.repository.load(copy.id))!);
      this.notice = 'Recovered as a copy';
      return;
    }
    await this.repository.truncateJournal(damaged.projectId, damaged.storedRevision, damaged.validLength);
    this.recovery = null;
    this.error = '';
    this.notice = 'Recovered valid edits';
    this.saveStatus = this.savedStatus();
    this.lock!.publishRevision(this.dispatcher.revision);
  }

  async downloadRecoveryData(): Promise<void> {
    const damaged = this.recovery;
    if (!damaged) throw new TypeError('No recovery data is available');
    const row = await this.repository.load(damaged.projectId);
    if (!row) throw new TypeError('Recovery data is missing');
    const blob = new Blob([JSON.stringify(row)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = `${row.id}-recovery.json`;
      document.body.append(link);
      link.click();
      link.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  }

  private async persistTransaction(commands: CommandEnvelopeV1[]): Promise<void> {
    if (!this.writable || this.recovery) throw new TypeError('Project is read only until recovery is complete');
    const projectId = commands[0]!.projectId;
    if (this.idleCompaction) clearTimeout(this.idleCompaction);
    this.idleCompaction = null;
    const before = this.dispatcher.revision;
    try { this.dispatcher.dispatchTransaction(commands); }
    catch (error) { await this.scheduleCompaction(projectId); throw error; }
    const entries = this.dispatcher.journal.slice(-commands.length);
    const write = this.repository.appendTransaction(projectId, before, entries);
    this.pendingSave = write;
    try {
      await write;
      if (this.lock?.mode === 'writer') this.lock.publishRevision(this.dispatcher.revision);
      this.saveStatus = this.savedStatus();
      this.error = '';
    } catch (error) {
      const row = await this.repository.load(projectId);
      this.dispatcher = row ? ProjectDispatcher.replay(row.snapshot, row.journal, row.checkpoint) : new ProjectDispatcher();
      this.error = error instanceof Error ? error.message : String(error);
      this.saveStatus = 'Save failed';
      await this.scheduleCompaction(projectId);
      throw error;
    } finally {
      if (this.pendingSave === write) this.pendingSave = null;
    }
    await this.scheduleCompaction(projectId);
  }

  private async persist(command: CommandEnvelopeV1, originalSvg?: Uint8Array): Promise<CommandResult> {
    if (!this.writable || this.recovery) throw new TypeError('Project is read only until recovery is complete');
    if (command.type === 'icon.importSvg' && !originalSvg) throw new TypeError('import.original-required');
    if (this.idleCompaction) clearTimeout(this.idleCompaction);
    this.idleCompaction = null;
    const before = this.dispatcher.revision;
    let result: CommandResult;
    try { result = this.dispatcher.dispatch(command); }
    catch (error) { await this.scheduleCompaction(command.projectId); throw error; }
    // An idempotent repeat (same commandId) returns the recorded result without a new journal entry.
    if (this.dispatcher.revision === before) return result;
    const entry = this.dispatcher.journal.at(-1)!;
    const write = command.type === 'icon.importSvg'
      ? this.repository.appendImport(command.projectId, before, this.dispatcher.revision, entry, originalSvg!)
      : this.repository.append(command.projectId, before, this.dispatcher.revision, entry);
    this.pendingSave = write;
    try {
      await write;
      if (this.lock?.mode === 'writer') this.lock.publishRevision(this.dispatcher.revision);
      this.saveStatus = this.savedStatus();
      this.notice = '';
      this.error = '';
      if (this.project) this.selection.reconcile(this.project);
    } catch (error) {
      const row = await this.repository.load(command.projectId);
      this.dispatcher = row ? ProjectDispatcher.replay(row.snapshot, row.journal, row.checkpoint) : new ProjectDispatcher();
      this.error = error instanceof Error ? error.message : String(error);
      this.saveStatus = 'Save failed';
      await this.scheduleCompaction(command.projectId);
      throw error;
    } finally {
      if (this.pendingSave === write) this.pendingSave = null;
    }
    await this.scheduleCompaction(command.projectId);
    return result;
  }

  /** Whether an external agent (WebMCP, WU-39) may mutate: this tab holds the write lock and no recovery is pending. */
  get acceptsExternalCommands(): boolean { return this.writable && !this.recovery; }

  /**
   * One externally built envelope (WebMCP adapter) through the same journalled, undoable path as UI edits. A dry run
   * only records its confirmation in the dispatcher; it never touches storage.
   */
  async dispatchExternal(command: CommandEnvelopeV1, attachments: Record<string, Uint8Array>): Promise<CommandResult> {
    if (!this.project) throw new TypeError('project.not-open: Open a project first');
    if (command.dryRun) return this.dispatcher.dispatch(command);
    const result = await this.persist(command, command.type === 'icon.importSvg' ? Object.values(attachments)[0] : undefined);
    this.onChanged?.();
    return result;
  }

  async create(gridSize: IconGridPreset = 24, start?: StartStyle): Promise<void> {
    if (![16, 24, 32].includes(gridSize)) throw new TypeError('Unknown icon grid preset');
    if (start && (!['outline', 'filled', 'duotone'].includes(start.style)
      || !Number.isFinite(start.strokeWidth) || start.strokeWidth <= 0 || start.strokeWidth > 24
      || !Number.isFinite(start.cornerRadius) || start.cornerRadius < 0 || start.cornerRadius > 12)) {
      throw new TypeError('Enter a valid style, stroke width and roundness');
    }
    const designSystem = defaultDesignSystem(gridSize);
    if (start) {
      designSystem.style = start.style;
      designSystem.stroke = { ...designSystem.stroke, width: quantize(start.strokeWidth) };
      designSystem.cornerRadius = quantize(start.cornerRadius);
    }
    this.notice = '';
    this.recoveredChanges = null;
    const id = uuidV7();
    this.fileHandle = null;
    this.fileSavedProjectId = null;
    this.fileSavedRevision = null;
    await this.openLock(id);
    this.dispatcher = new ProjectDispatcher();
    this.recovery = null;
    this.selection.clear();
    this.currentIconId = null;
    this.storageDurability = null;
    // One gesture, one undo unit (I-9): the project and its default export profiles commit as a transaction.
    const commands: CommandEnvelopeV1[] = [
      { ...this.base(id), expectedRevision: 0, type: 'project.create', payload: {
        id, name: 'Untitled project', designSystem } },
      { ...this.base(id), expectedRevision: 1, type: 'exportProfile.upsert',
        payload: { profile: { id: uuidV7(), name: 'web-svg', target: 'svg',
          options: { precision: 3, sizeAttrs: true, paintMode: 'currentColor', metadata: false } } } },
      { ...this.base(id), expectedRevision: 2, type: 'exportProfile.upsert',
        payload: { profile: { id: uuidV7(), name: 'web-sprite', target: 'sprite',
          options: { idPrefix: 'if-', precision: 3 } } } },
    ];
    await this.persistTransaction(commands);
    sessionMarker(id, 'open');
    this.watchPageHide(id);
    localStorage.setItem(POINTER, id);
    void this.refreshStorageDurability(id, true);
  }

  async renameProject(requestedName: string): Promise<void> {
    const project = this.project;
    if (!project) throw new TypeError('Create a project first');
    const name = requestedName.trim();
    if (!name || name.length > 120) throw new TypeError('Project name must be 1–120 characters');
    if (name === project.name) return;
    await this.persist({ ...this.base(project.id), type: 'project.rename', payload: { name } });
  }

  /**
   * Draw screen edits (ADR-037): one command is one journal entry and one undo step; several commit as one transaction, so "undo snap"
   * (remove and add) is one step too.
   */
  async applyDrawEdits(edits: readonly DrawEdit[]): Promise<void> {
    const project = this.project;
    if (!project || !edits.length) throw new TypeError('Create a project first');
    const commands = edits.map((edit, index): CommandEnvelopeV1 => ({ ...this.base(project.id), ...edit,
      expectedRevision: this.dispatcher.revision + index }));
    if (commands.length === 1) await this.persist(commands[0]!);
    else {
      await this.persistTransaction(commands);
      if (this.project) this.selection.reconcile(this.project);
    }
  }

  async addIcon(): Promise<void> {
    const project = this.project;
    if (!project) throw new TypeError('Create a project first');
    let index = 1;
    while (project.icons.some(icon => icon.name === `icon-${index}`)) index++;
    const icon: IconV1 = { id: uuidV7(), name: `icon-${index}`, aliases: [], tags: [],
      viewBox: [0, 0, project.designSystem.grid.width, project.designSystem.grid.height],
      nodes: [], variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [] };
    await this.persist({ ...this.base(project.id), type: 'icon.add', payload: { icon } });
    this.currentIconId = icon.id;
    this.selection.clear();
  }

  async renameIcon(requestedName: string, iconId = this.currentIconId): Promise<void> {
    const project = this.project;
    const icon = project?.icons.find(item => item.id === iconId);
    if (!project || !icon) throw new TypeError('Select an icon first');
    // Only the shape of the name is checked here: the model refuses a duplicate.
    const problem = renameProblem([], icon.id, requestedName);
    if (problem) throw new TypeError(problem);
    const name = normalizeIconName(requestedName);
    if (name === icon.name) return;
    await this.persist({ ...this.base(project.id), type: 'icon.rename', payload: { iconId: icon.id, name } });
  }

  /** Removes one icon (ADR-037), one undo step. When it was the current one, its neighbour becomes current. */
  async removeIcon(iconId: string): Promise<void> {
    const project = this.project;
    if (!project?.icons.some(icon => icon.id === iconId)) throw new TypeError('That icon no longer exists');
    const next = neighbourAfterRemove(project.icons, iconId);
    const current = this.currentIconId === iconId;
    await this.persist({ ...this.base(project.id), type: 'icon.remove', payload: { iconId } });
    if (current) { this.currentIconId = next; this.selection.clear(); }
  }

  async setIconAccessibility(kind: IconV1['accessibility']['kind'], requestedLabel: string): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon) throw new TypeError('Select an icon first');
    if (kind !== 'decorative' && kind !== 'informative' && kind !== 'interactive') throw new TypeError('Unknown icon accessibility kind');
    const label = requestedLabel.trim();
    if (kind !== 'decorative' && (!label || label.length > 120)) {
      throw new TypeError(kind === 'informative' ? 'Informative icons need a label of 1–120 characters'
        : 'Interactive icons need the name of their button or link, 1–120 characters');
    }
    const accessibility: IconV1['accessibility'] = kind === 'decorative' ? { kind } : { kind, label };
    if (JSON.stringify(icon.accessibility) === JSON.stringify(accessibility)) return;
    await this.persist({ ...this.base(project.id), type: 'icon.updateMetadata',
      payload: { iconId: icon.id, patch: { accessibility } } });
  }

  async updateSetStyle(style: ProjectV1['designSystem']['style'], width: number, cornerRadius: number): Promise<void> {
    const project = this.project;
    if (!project) throw new TypeError('Create a project first');
    if (!['outline', 'filled', 'duotone', 'custom'].includes(style)
      || !Number.isFinite(width) || width <= 0 || width > 24
      || !Number.isFinite(cornerRadius) || cornerRadius < 0 || cornerRadius > 12) {
      throw new TypeError('Enter a valid style, stroke width and roundness');
    }
    const strokeWidth = quantize(width);
    const roundness = quantize(cornerRadius);
    if (project.designSystem.style === style && project.designSystem.stroke.width === strokeWidth
      && project.designSystem.cornerRadius === roundness) return;
    await this.persist({ ...this.base(project.id), type: 'project.updateDesignSystem', payload: { patch: {
      style, stroke: { ...project.designSystem.stroke, width: strokeWidth }, cornerRadius: roundness,
    } } });
  }

  /** Padding is the uniform safe-area margin in grid units; a separate journalled command from the style fields. */
  async updateSetPadding(requested: number): Promise<void> {
    const project = this.project;
    if (!project) throw new TypeError('Create a project first');
    const limit = Math.min(project.designSystem.grid.width, project.designSystem.grid.height) / 4;
    if (!Number.isFinite(requested) || requested < 0 || requested > limit) {
      throw new TypeError(`Enter a padding from 0 to ${limit} grid units`);
    }
    const padding = quantize(requested);
    const current = project.designSystem.safeArea;
    if ([current.top, current.right, current.bottom, current.left].every(side => side === padding)) return;
    await this.persist({ ...this.base(project.id), type: 'project.updateDesignSystem', payload: { patch: {
      safeArea: { top: padding, right: padding, bottom: padding, left: padding },
    } } });
  }

  async previewBatchStyle(kind: BatchKind, subsetIconIds?: string[], selected = false): Promise<BatchStylePreview> {
    const project = this.project;
    if (!project || !this.writable || !project.icons.length) throw new TypeError('Add icons before applying a set style');
    if (subsetIconIds && (!subsetIconIds.length
      || subsetIconIds.some(iconId => !project.icons.some(icon => icon.id === iconId)))) {
      throw new TypeError('Batch preview is stale; preview again');
    }
    const iconIds = subsetIconIds ?? project.icons.map(icon => icon.id);
    const base = this.base(project.id);
    const preview = await previewBatchInWorker(project, { ...base, dryRun: true,
      type: 'set.applyStyle', payload: { iconIds, changes: structuredClone(BATCH_CHANGES[kind]) } });
    const paint = (value: { kind: string; value?: string; token?: string } | undefined): string =>
      !value || value.kind === 'none' ? 'none' : value.kind === 'token' ? `token ${value.token}` : `colour ${value.value}`;
    const describe = (node: SceneNodeV1, other: SceneNodeV1): string => {
      const parts: string[] = [];
      const stroke = 'stroke' in node ? node.stroke : undefined;
      const otherStroke = 'stroke' in other ? other.stroke : undefined;
      const sameStroke = (a: typeof stroke, b: typeof otherStroke): boolean => a !== undefined && b !== undefined
        && a.width === b.width && a.cap === b.cap && a.join === b.join && a.miterLimit === b.miterLimit;
      if (stroke && !sameStroke(stroke, otherStroke)) {
        parts.push(`${stroke.width} units · ${stroke.cap} cap · ${stroke.join} join · ${stroke.miterLimit} miter limit`);
      }
      if (node.type === 'rect' && other.type === 'rect' && (node.rx !== other.rx || node.ry !== other.ry)) {
        parts.push(`corner radius ${node.rx}`);
      }
      if ('fill' in node && node.fill && JSON.stringify(node.fill) !== JSON.stringify('fill' in other ? other.fill : undefined)) {
        parts.push(`fill ${paint(node.fill)}`);
      }
      if (stroke && JSON.stringify(stroke.paint) !== JSON.stringify(otherStroke?.paint)) {
        parts.push(`stroke paint ${paint(stroke.paint)}`);
      }
      return parts.join('; ');
    };
    const changes = preview.patches.map(patch => {
      if (patch.op !== 'replace') throw new TypeError('Batch diff is not a replacement');
      const icon = project.icons[Number(patch.path[1])]!;
      const before = patch.before as SceneNodeV1;
      const after = patch.after as SceneNodeV1;
      return { iconName: icon.name, nodeName: before.name ?? before.type,
        before: describe(before, after), after: describe(after, before) };
    });
    const icons = preview.icons.map(item => ({ iconName: project.icons.find(icon => icon.id === item.iconId)!.name,
      before: `data:image/svg+xml,${encodeURIComponent(item.beforeSvg)}`,
      after: `data:image/svg+xml,${encodeURIComponent(item.afterSvg)}` }));
    const notApplicable = preview.notApplicable.map(item => ({
      iconName: project.icons.find(icon => icon.id === item.iconId)!.name, reason: item.reason }));
    return { kind, selected, revision: project.revision, commandId: base.commandId,
      iconIds: preview.rejected ? iconIds : preview.iconIds, changes, icons, notApplicable,
      rejected: preview.rejected, subset: subsetIconIds !== undefined,
      eligibleIconIds: preview.rejected ? preview.iconIds : iconIds };
  }

  async applyBatchStyle(preview: BatchStylePreview): Promise<void> {
    const project = this.project;
    if (!project || !this.writable || project.revision !== preview.revision
      || preview.rejected || !preview.changes.length || !preview.iconIds.length
      || new Set(preview.iconIds).size !== preview.iconIds.length
      || preview.iconIds.some(iconId => !project.icons.some(icon => icon.id === iconId))) {
      throw new TypeError('Batch preview is stale; preview again');
    }
    await this.persist({ ...this.base(project.id), confirmsDryRun: preview.commandId,
      type: 'set.applyStyle', payload: { iconIds: preview.iconIds,
        changes: structuredClone(BATCH_CHANGES[preview.kind]) } });
  }

  async applyRuleFix(diagnostic: RuleDiagnostic): Promise<void> {
    const project = this.project;
    if (!project || !this.writable) throw new TypeError('Project is read only');
    const proposal = proposeRuleFix(project, diagnostic);
    if (!proposal) throw new TypeError('Rule fix is stale or unsupported');
    const fix = { ...this.base(project.id), ...proposal };
    await this.persist({ ...this.base(project.id), type: 'rule.applyFix',
      payload: { diagnostic: { code: diagnostic.code, severity: diagnostic.severity,
        iconId: diagnostic.iconId, message: diagnostic.message, remediation: diagnostic.remediation,
        ...(diagnostic.nodeId === undefined ? {} : { nodeId: diagnostic.nodeId }),
        ...(diagnostic.segmentIndex === undefined ? {} : { segmentIndex: diagnostic.segmentIndex }), fix } } });
  }

  async importSvg(originalSvg: Uint8Array, requestedName: string,
    provenance: Pick<ProvenanceRecordV1, 'source' | 'author' | 'license' | 'attribution' | 'tracedFrom'> = {}): Promise<ImportDiagnosticV1[]> {
    const project = this.project;
    if (!project) throw new TypeError('Create a project first');
    if (!this.writable || this.recovery) throw new TypeError('Project is read only until recovery is complete');
    const baseName = requestedName.replace(/\.svg$/i, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64)
      || 'imported-icon';
    let name = baseName;
    let suffix = 2;
    while (project.icons.some(icon => icon.name === name)) {
      const tail = `-${suffix++}`;
      name = `${baseName.slice(0, 64 - tail.length)}${tail}`;
    }
    const { grid, safeArea } = project.designSystem;
    // The art is fitted to the project canvas in the same import command, with a diagnostic (UX: Import existing set).
    const prepared = await prepareSvgImportInWorker(originalSvg, {
      iconId: uuidV7(), provenanceId: uuidV7(), name, fit: { width: grid.width, height: grid.height, safeArea: { ...safeArea } },
    });
    const icon = provenance.tracedFrom ? { ...prepared.icon, nodes: nameTracedLayers(prepared.icon.nodes, provenance.tracedFrom) } : prepared.icon;
    await this.persist({ ...this.base(project.id), type: 'icon.importSvg',
      payload: { icon, provenance: { ...prepared.provenance, source: requestedName, ...provenance },
        diagnostics: prepared.diagnostics } },
    prepared.originalSvg);
    this.currentIconId = prepared.icon.id;
    this.selection.clear();
    return prepared.diagnostics;
  }

  /**
   * ADR-030: an icon traced from a bitmap enters through the same `icon.importSvg` command as an imported file, so the hardened importer
   * checks the tracer's SVG and the result is journalled and undoable. The SVG is the preserved original; the raster is not stored,
   * only its name, size, SHA-256 and the tracer settings (`tracedFrom`).
   */
  async importTracedSvg(svg: Uint8Array, requestedName: string, tracedFrom: TracedFromV1): Promise<ImportDiagnosticV1[]> {
    return this.importSvg(svg, requestedName, { source: `Traced from bitmap ${tracedFrom.fileName}`, tracedFrom });
  }

  async addStarterIcon(name: StarterIconName): Promise<void> {
    const entry = (await loadStarterLibrary()).find(icon => icon.name === name);
    if (!entry) throw new TypeError('starter.not-found');
    const originalSvg = new TextEncoder().encode(starterSvg(entry, this.project?.designSystem.grid.width ?? 24));
    await this.importSvg(originalSvg, `${name}.svg`, {
      source: `IconForge starter library/${name}.svg`, author: 'Ramana Reddy Chamakura',
      license: 'MIT', attribution: 'Copyright (c) 2026 Ramana Reddy Chamakura',
    });
  }

  /** Outline shapes are created outlined; Beginner never converts between outline and filled (I-12). */
  private paintFor(project: ProjectV1, outline: boolean) {
    const paint = { kind: 'token' as const, token: project.designSystem.defaultPaintToken };
    return outline
      ? { fill: { kind: 'none' as const }, stroke: { paint, ...project.designSystem.stroke } }
      : { fill: paint };
  }

  async addRectangle(rounded = false, outline = false): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon) throw new TypeError('Add an icon first');
    const size = project.designSystem.grid.width;
    const inset = Math.round(size / 6);
    const radius = rounded ? Math.min(project.designSystem.cornerRadius, (size - inset * 2) / 2) : 0;
    const node: SceneNodeV1 = { id: uuidV7(), type: 'rect', visible: true, locked: false,
      x: inset, y: inset, width: size - inset * 2, height: size - inset * 2,
      rx: radius, ry: radius, ...this.paintFor(project, outline) };
    await this.persist({ ...this.base(project.id), type: 'node.add',
      payload: { iconId: icon.id, index: icon.nodes.length, node } });
  }

  async addPolygon(closed = true): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon) throw new TypeError('Add an icon first');
    const size = project.designSystem.grid.width;
    const inset = Math.round(size / 6);
    const node: SceneNodeV1 = { id: uuidV7(), type: 'polyline', visible: true, locked: false,
      points: [inset, size - inset, size / 2, inset, size - inset, size - inset], closed,
      fill: closed ? { kind: 'token', token: project.designSystem.defaultPaintToken } : { kind: 'none' },
      ...(closed ? {} : { stroke: { paint: { kind: 'token' as const, token: project.designSystem.defaultPaintToken },
        ...project.designSystem.stroke } }) };
    await this.persist({ ...this.base(project.id), type: 'node.add',
      payload: { iconId: icon.id, index: icon.nodes.length, node } });
  }

  async addEllipse(outline = false): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon) throw new TypeError('Add an icon first');
    const size = project.designSystem.grid.width;
    const radius = Math.round(size / 3);
    const node: SceneNodeV1 = { id: uuidV7(), type: 'ellipse', visible: true, locked: false,
      cx: size / 2, cy: size / 2, rx: radius, ry: radius, ...this.paintFor(project, outline) };
    await this.persist({ ...this.base(project.id), type: 'node.add',
      payload: { iconId: icon.id, index: icon.nodes.length, node } });
  }

  async addLine(): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon) throw new TypeError('Add an icon first');
    const size = project.designSystem.grid.width;
    const inset = Math.round(size / 6);
    const node: SceneNodeV1 = { id: uuidV7(), type: 'line', visible: true, locked: false,
      x1: inset, y1: size - inset, x2: size - inset, y2: inset,
      stroke: { paint: { kind: 'token', token: project.designSystem.defaultPaintToken },
        ...project.designSystem.stroke } };
    await this.persist({ ...this.base(project.id), type: 'node.add',
      payload: { iconId: icon.id, index: icon.nodes.length, node } });
  }

  select(nodeId: string, toggle = false): void {
    this.pathPoint = null;
    const project = this.project;
    const icon = this.icon;
    if (project && icon) {
      if (toggle) this.selection.toggle(project, icon.id, nodeId);
      else this.selection.replace(project, icon.id, [nodeId]);
    }
  }

  async groupSelected(): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    const nodeIds = this.selection.snapshot.nodeIds;
    if (!project || !icon || nodeIds.length < 2) return;
    const positions = nodeIds.map(id => icon.nodes.findIndex(node => node.id === id));
    if (positions.some(index => index < 0)) throw new TypeError('Group top-level layers only');
    const groupId = uuidV7();
    await this.persist({ ...this.base(project.id), type: 'node.group',
      payload: { iconId: icon.id, nodeIds, groupId, index: Math.min(...positions) } });
    this.selection.replace(this.project!, icon.id, [groupId]);
  }

  async ungroupSelected(): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    const ids = this.selection.snapshot.nodeIds;
    const group = icon?.nodes.find(node => node.id === ids[0] && node.type === 'group');
    if (!project || !icon || ids.length !== 1 || !group || group.type !== 'group') return;
    const children = group.children.map(node => node.id);
    await this.persist({ ...this.base(project.id), type: 'node.ungroup',
      payload: { iconId: icon.id, groupId: group.id } });
    this.selection.replace(this.project!, icon.id, children);
  }

  async removeSelected(): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    const nodeIds = this.selection.snapshot.nodeIds;
    if (!project || !icon || nodeIds.length === 0) return;
    await this.persist({ ...this.base(project.id), type: 'node.remove',
      payload: { iconId: icon.id, nodeIds } });
  }

  async setFillColor(color: string): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    const node = this.selectedNode;
    if (!project || !icon || !node || !this.styleableSelection) throw new TypeError('Select a fillable shape');
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) throw new TypeError('Fill color must be a hex color');
    await this.persist({ ...this.base(project.id), type: 'node.update', payload: {
      iconId: icon.id, nodeId: node.id, ops: [{ op: 'setFill', fill: { kind: 'color', value: color.toLowerCase() } }],
    } });
  }

  async setStrokeWidth(width: number): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    const node = this.selectedNode;
    if (!project || !icon || !node || node.locked || !('stroke' in node) || !node.stroke) {
      throw new TypeError('Select a stroked shape');
    }
    if (!Number.isFinite(width) || width <= 0) throw new TypeError('Stroke width must be positive');
    const stroke = { ...node.stroke, width: quantize(width) };
    await this.persist({ ...this.base(project.id), type: 'node.update', payload: {
      iconId: icon.id, nodeId: node.id, ops: [{ op: 'setStroke', stroke }],
    } });
  }

  async setCornerRadius(radius: number): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    const node = this.selectedNode;
    if (!project || !icon || !node || node.type !== 'rect' || node.locked) {
      throw new TypeError('Select an unlocked rectangle to edit roundness');
    }
    if (!Number.isFinite(radius) || radius < 0 || radius > Math.min(node.width, node.height) / 2) {
      throw new TypeError('Roundness must fit inside the rectangle');
    }
    const rounded = quantize(radius);
    if (node.rx === rounded && node.ry === rounded) return;
    await this.persist({ ...this.base(project.id), type: 'node.update', payload: {
      iconId: icon.id, nodeId: node.id, ops: [{ op: 'setCornerRadius', radius: rounded }],
    } });
  }

  get expertMode(): boolean {
    const id = this.project?.id;
    try { return Boolean(id) && localStorage.getItem(MODE_PREFIX + id) === 'expert'; } catch { return false; }
  }

  setExpertMode(expert: boolean): void {
    const id = this.project?.id;
    if (!id) return;
    try {
      if (expert) localStorage.setItem(MODE_PREFIX + id, 'expert');
      else localStorage.removeItem(MODE_PREFIX + id);
    } catch { /* preference is best effort */ }
  }

  /** Expert inspector: one journalled `node.update` with typed ops for the single selected layer. */
  async updateSelectedNode(ops: NodeUpdateOp[]): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    const node = this.selectedNode;
    if (!project || !icon || !node) throw new TypeError('Select one layer');
    if (node.locked) throw new TypeError('Unlock the layer to edit it');
    const variant = this.activeVariant;
    if (variant) {
      // The same typed ops run on the variant's resolved scene (so they are validated like any node edit) and the
      // result is stored as one override on the variant.
      const scene: IconV1 = { ...icon, nodes: variantScene(icon, variant.id), variants: [] };
      const trial = applyProjectCommand({ ...project, icons: project.icons.map(candidate => candidate.id === icon.id ? scene : candidate) },
        { ...this.base(project.id), type: 'node.update', payload: { iconId: icon.id, nodeId: node.id, ops } });
      const after = findNode(trial.project.icons.find(candidate => candidate.id === icon.id)!.nodes, node.id)!;
      await this.saveVariant({ ...variant, overrides: overridesForEdit(icon, variant.overrides, node.id, after, uuidV7) });
      return;
    }
    await this.persist({ ...this.base(project.id), type: 'node.update', payload: { iconId: icon.id, nodeId: node.id, ops } });
  }

  /** Expert Components dock: a component whose body is a copy (fresh ids) of the selected top-level layers. */
  async createComponentFromSelection(requestedName: string): Promise<void> {
    const project = this.project;
    const layers = this.selectedLayers();
    if (!project || !this.icon || !layers.length) throw new TypeError('Select the layers to turn into a component');
    const name = slugName(requestedName, 'Component name');
    if (project.components.some(component => component.name === name)) throw new TypeError('A component with that name already exists');
    const component: ComponentV1 = { id: uuidV7(), name, parameters: [], bindings: [], nodes: cloneWithFreshIds(layers, uuidV7) };
    await this.persist({ ...this.base(project.id), type: 'component.add', payload: { component } });
  }

  async saveComponent(component: ComponentV1): Promise<void> {
    const project = this.project;
    if (!project) throw new TypeError('Create a project first');
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(component.name) || component.name.length > 64) throw new TypeError('Component name must use letters, numbers and hyphens');
    assertComponentRenders(project, component);
    await this.persist({ ...this.base(project.id), type: 'component.update', payload: { component } });
  }

  async removeComponent(componentId: string): Promise<void> {
    const project = this.project;
    if (!project) throw new TypeError('Create a project first');
    await this.persist({ ...this.base(project.id), type: 'component.remove', payload: { componentId } });
  }

  /** Inserts one instance (`component.instantiate`) at the top of the open icon's scene and selects it. */
  async insertComponent(componentId: string, args: Record<string, ParamValueV1>): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    const component = project?.components.find(candidate => candidate.id === componentId);
    if (!project || !icon || !component) throw new TypeError('Choose an icon and a component');
    if (this.activeVariant) throw new TypeError('Finish editing the variant before inserting a component');
    if (unboundParameters(component).length) throw new TypeError('svg.instance.parameters-unbound');
    const nodeId = uuidV7();
    await this.persist({ ...this.base(project.id), type: 'component.instantiate',
      payload: { iconId: icon.id, index: icon.nodes.length, nodeId, componentId, arguments: args } });
    this.selection.replace(this.project!, icon.id, [nodeId]);
  }

  async addVariant(requestedName: string, dimensions: VariantV1['dimensions'], opticalMaster = false): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon) throw new TypeError('Select an icon first');
    const name = slugName(requestedName, 'Variant name');
    if (icon.variants.some(variant => variant.name === name)) throw new TypeError('A variant with that name already exists');
    if (opticalMaster && icon.variants.some(variant => variant.opticalMaster && variant.dimensions.size === dimensions.size)) {
      throw new TypeError('This icon already has an optical-size master for that size');
    }
    if (opticalMaster && dimensions.size === icon.viewBox[2]) throw new TypeError('The base icon already covers its own grid size');
    const variant: VariantV1 = { id: uuidV7(), name, dimensions, overrides: [], ...(opticalMaster ? { opticalMaster: true as const } : {}) };
    await this.persist({ ...this.base(project.id), type: 'variant.add', payload: { iconId: icon.id, variant } });
    this.editingVariantId = variant.id;
  }

  async saveVariant(variant: VariantV1): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon) throw new TypeError('Select an icon first');
    await this.persist({ ...this.base(project.id), type: 'variant.update', payload: { iconId: icon.id, variant } });
  }

  async removeVariant(variantId: string): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon) throw new TypeError('Select an icon first');
    if (this.editingVariantId === variantId) this.editingVariantId = null;
    await this.persist({ ...this.base(project.id), type: 'variant.remove', payload: { iconId: icon.id, variantId } });
  }

  // --- Recipes (WU-41): the recipe document lives with the project; the evaluated geometry is what the icon holds. ---

  /** The recipe stored for an icon, as untrusted data (the panel validates it with the recipe schema), or null. */
  recipeOf(icon: IconV1 | null = this.icon): unknown {
    const project = this.project;
    return project && icon ? storedRecipe(project, icon.recipeRef) : null;
  }

  /** The reference an update of `icon` stores its recipe under: its own, or a fresh one when another icon shares it. */
  recipeIdFor(icon: IconV1): string {
    const shared = icon.recipeRef !== undefined && this.project?.icons.some(other => other.id !== icon.id && other.recipeRef === icon.recipeRef);
    return icon.recipeRef !== undefined && !shared ? icon.recipeRef : uuidV7();
  }

  newIconId(): string { return uuidV7(); }

  private recipeEnvelope(spec: RecipeSpec, actor: 'user' | 'ai-proposal'): CommandEnvelopeV1 {
    const project = this.project;
    if (!project || !this.writable || this.recovery) throw new TypeError('Project is read only');
    const base = { ...this.base(project.id), actor: { kind: actor } };
    if (spec.target.kind === 'update') {
      const target = spec.target;
      if (!project.icons.some(icon => icon.id === target.iconId)) throw new TypeError('Icon not found');
      return { ...base, type: 'icon.applyRecipe', payload: { iconId: target.iconId, recipeId: target.recipeId, recipe: spec.recipe,
        viewBox: spec.viewBox, nodes: spec.nodes } };
    }
    let name = slugName(spec.target.name, 'Icon name');
    const taken = new Set(project.icons.map(icon => icon.name));
    for (let suffix = 2; taken.has(name); suffix++) name = `${slugName(spec.target.name, 'Icon name').slice(0, 58)}-${suffix}`;
    const icon: IconV1 = { id: spec.target.iconId, name, aliases: [], tags: [], viewBox: spec.viewBox, nodes: spec.nodes, variants: [],
      accessibility: { kind: 'decorative' }, provenanceIds: [], recipeRef: spec.target.recipeId };
    return { ...base, type: 'icon.addFromRecipe', payload: { icon, recipe: spec.recipe } };
  }

  /** User edit of a recipe: one journalled, undoable command. */
  async applyRecipe(spec: RecipeSpec): Promise<void> {
    await this.persist(this.recipeEnvelope(spec, 'user'));
    this.currentIconId = spec.target.iconId;
    this.selection.clear();
  }

  /**
   * AI proposals never apply directly: the dispatcher's policy requires a matching dry run for the `ai-proposal` actor.
   * This records that dry run (in memory, nothing stored) and returns the id the confirmed apply must cite.
   */
  previewRecipeProposal(spec: RecipeSpec): RecipeConfirmation {
    const command = { ...this.recipeEnvelope(spec, 'ai-proposal'), dryRun: true };
    this.dispatcher.dispatch(command);
    return { commandId: command.commandId, revision: this.dispatcher.revision };
  }

  /** The user's explicit confirmation of a previewed proposal: one journalled command with actor `ai-proposal`, undoable. */
  async confirmRecipeProposal(spec: RecipeSpec, confirmation: RecipeConfirmation): Promise<void> {
    if (confirmation.revision !== this.dispatcher.revision) throw new TypeError('The project changed since the preview; review the proposal again');
    await this.persist({ ...this.recipeEnvelope(spec, 'ai-proposal'), confirmsDryRun: confirmation.commandId });
    this.currentIconId = spec.target.iconId;
    this.selection.clear();
  }

  /** Selected top-level layers in scene order (Expert Boolean and outline commands act on these). */
  private selectedLayers(): SceneNodeV1[] {
    const ids = this.selection.snapshot.nodeIds;
    return (this.icon?.nodes ?? []).filter(node => ids.includes(node.id));
  }

  /** Why Boolean cannot run on the current selection, or null when it can. */
  get booleanBlockedReason(): string | null {
    const layers = this.selectedLayers();
    if (layers.length < 2 || layers.length !== this.selection.snapshot.nodeIds.length) return 'Select two or more top-level layers.';
    if (layers.some(node => node.locked)) return 'Unlock the selected layers first.';
    if (layers.some(node => booleanOperand(node) === null)) {
      return 'Boolean needs closed, unstroked shapes (boolean.invalid-input). Outline strokes or close paths first.';
    }
    return null;
  }

  /** Why Outline stroke cannot run on the current selection, or null when it can. */
  get outlineBlockedReason(): string | null {
    const layers = this.selectedLayers();
    if (!layers.length || layers.length !== this.selection.snapshot.nodeIds.length) return 'Select one or more top-level stroked layers.';
    if (layers.some(node => node.locked)) return 'Unlock the selected layers first.';
    const stroked = (node: SceneNodeV1) => 'stroke' in node && node.stroke !== undefined && node.stroke.paint.kind !== 'none' && strokePathOf(node) !== null;
    if (layers.some(node => !stroked(node))) return 'Outline stroke needs layers with a visible stroke.';
    if (layers.some(node => 'stroke' in node && node.stroke?.dash?.length)) return 'Dashed strokes cannot be outlined yet (outline.dash-unsupported).';
    return null;
  }

  /** Expert Boolean: the Paper.js worker folds the operands; one `node.boolean` command applies only a valid result. */
  async booleanSelected(op: BooleanOp): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    const reason = this.booleanBlockedReason;
    if (!project || !icon) throw new TypeError('Add an icon first');
    if (reason) throw new TypeError(reason);
    const layers = this.selectedLayers();
    const operands = layers.map(node => booleanOperand(node)!);
    const { runBoolean } = await import('./expert-geometry.js');
    const outcome = await runBoolean({ operands, op });
    if (!outcome.path) {
      const code = outcome.diagnostics[0]?.code ?? 'boolean.unsupported-geometry';
      throw new TypeError(code === 'boolean.empty-result' ? 'The result is empty, so nothing changed (boolean.empty-result).'
        : `The Boolean could not be computed, so nothing changed (${code}).`);
    }
    const resultId = uuidV7();
    await this.persist({ ...this.base(project.id), type: 'node.boolean',
      payload: { iconId: icon.id, nodeIds: layers.map(node => node.id), op, resultId, result: outcome.path } });
    this.selection.replace(this.project!, icon.id, [resultId]);
    this.pathPoint = null;
  }

  /** Expert Outline stroke: the Rust/WASM engine expands each stroke; one `node.outlineStroke` command applies all. */
  async outlineSelected(): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    const reason = this.outlineBlockedReason;
    if (!project || !icon) throw new TypeError('Add an icon first');
    if (reason) throw new TypeError(reason);
    const layers = this.selectedLayers();
    const items = layers.map(node => {
      const { paint: _paint, ...stroke } = (node as Extract<SceneNodeV1, { stroke?: unknown }>).stroke!;
      return { path: strokePathOf(node)!, stroke };
    });
    const { runOutline } = await import('./expert-geometry.js');
    const outcome = await runOutline(items);
    const failed = outcome.paths.findIndex(path => path === null);
    if (failed >= 0) {
      const code = outcome.diagnostics.find(item => item.severity === 'error')?.code ?? 'outline.invalid-output';
      throw new TypeError(code === 'font.dash-unsupported' ? 'Dashed strokes cannot be outlined yet (outline.dash-unsupported).'
        : `The stroke could not be outlined, so nothing changed (${code}).`);
    }
    const resultIds = layers.map(() => uuidV7());
    await this.persist({ ...this.base(project.id), type: 'node.outlineStroke',
      payload: { iconId: icon.id, nodeIds: layers.map(node => node.id), resultIds, results: outcome.paths as NonNullable<typeof outcome.paths[number]>[] } });
    this.selection.replace(this.project!, icon.id, resultIds);
    this.pathPoint = null;
  }

  /** Why Thicken or Round corners cannot run on the selected shape, or null when it can. */
  get reshapeBlockedReason(): string | null {
    const node = this.selectedNode;
    if (!node) return 'Select one filled shape.';
    if (this.activeVariant) return 'Switch back to the base icon to reshape a filled shape.';
    if (node.locked) return 'This layer is locked. Unlock it to edit.';
    if (booleanOperand(node) === null) return 'Thicken and round corners need a closed filled shape with no stroke.';
    return null;
  }

  /**
   * Filled-shape Weight and Roundness: the Rust/WASM engine offsets or rounds the shape in icon coordinates and one
   * `node.reshapeFill` replaces it in place (same layer, same id; the result is a path).
   */
  async reshapeSelected(op: ReshapeOpV1): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon) throw new TypeError('Add an icon first');
    const reason = this.reshapeBlockedReason;
    if (reason) throw new TypeError(reason);
    const amount = op.kind === 'offset' ? op.distance : op.radius;
    if (!Number.isFinite(amount) || Math.abs(amount) > MAX_RESHAPE_DISTANCE) throw new TypeError(`Enter a number up to ${MAX_RESHAPE_DISTANCE}`);
    if (op.kind === 'round' && amount < 0) throw new TypeError('Corner radius cannot be negative');
    if (quantize(amount) === 0) return;
    const value = quantize(amount);
    const exact: ReshapeOpV1 = op.kind === 'offset' ? { ...op, distance: value } : { kind: 'round', radius: value };
    const node = this.selectedNode!;
    const operand = booleanOperand(node)!;
    const { runReshape } = await import('./expert-geometry.js');
    const outcome = await runReshape({ path: operand.path, fillRule: operand.fillRule, op: exact });
    if (!outcome.path) {
      const code = outcome.diagnostics.find(item => item.severity === 'error')?.code ?? 'outline.invalid-output';
      throw new TypeError(code === 'reshape.empty-result' ? 'Thinning by that much leaves nothing, so nothing changed (reshape.empty-result).'
        : `The shape could not be reshaped, so nothing changed (${code}).`);
    }
    await this.persist({ ...this.base(project.id), type: 'node.reshapeFill',
      payload: { iconId: icon.id, nodeIds: [node.id], op: exact, results: [outcome.path] } });
    this.notice = outcome.diagnostics.some(item => item.code === 'reshape.parts-removed')
      ? 'Parts thinner than the corner diameter were removed. Undo if you want them back.' : '';
    this.pathPoint = null;
  }

  /** Live SVG editor apply: one `source.replaceIcon` with the importer's reconciled scene; invalid input never gets here. */
  async replaceIconSource(payload: { source: string; idHints: string[]; viewBox: IconV1['viewBox']; nodes: SceneNodeV1[] }): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon) throw new TypeError('Select an icon first');
    await this.persist({ ...this.base(project.id), type: 'source.replaceIcon', payload: { iconId: icon.id, ...payload } });
    this.pathPoint = null;
  }

  async addPath(): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon) throw new TypeError('Add an icon first');
    const size = project.designSystem.grid.width;
    const a = Math.round(size / 6);
    const b = size - a;
    const mid = size / 2;
    const node: SceneNodeV1 = { id: uuidV7(), type: 'path', visible: true, locked: false, fillRule: 'nonzero',
      path: [{ start: [a, b], closed: false, segments: [{ k: 'C', c1: [a, a], c2: [mid, a], to: [mid, mid] },
        { k: 'L', to: [b, b] }] }],
      stroke: { paint: { kind: 'token', token: project.designSystem.defaultPaintToken }, ...project.designSystem.stroke } };
    await this.persist({ ...this.base(project.id), type: 'node.add',
      payload: { iconId: icon.id, index: icon.nodes.length, node } });
    this.selection.replace(this.project!, icon.id, [node.id]);
    this.pathPoint = null;
  }

  /** The chosen path point if it still exists (undo or another edit may have removed it). */
  get currentPathPoint(): PathPointRef | null {
    const node = this.selectedPath;
    const ref = this.pathPoint;
    if (!node || !ref) return null;
    try { pathPoint(node.path, ref); return ref; } catch { return null; }
  }

  selectPathPoint(ref: PathPointRef | null): void { this.pathPoint = ref ? { ...ref } : null; }

  /** One journalled `path.editSegments` for the selected path (keyboard and dock actions). */
  async editSelectedPath(edits: PathSegmentEditV1[], next: PathPointRef | null = this.pathPoint): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    const node = this.selectedPath;
    if (!project || !icon || !node) throw new TypeError('Select one path layer');
    if (node.locked) throw new TypeError('Unlock the layer to edit its nodes');
    if (!edits.length) return;
    await this.persist({ ...this.base(project.id), type: 'path.editSegments', payload: { iconId: icon.id, nodeId: node.id, edits } });
    this.pathPoint = next;
  }

  beginPathDrag(ref: PathPointRef): void {
    const project = this.project;
    const icon = this.icon;
    const node = this.selectedPath;
    if (!project || !icon || !node || node.locked || !this.writable) return;
    this.pathPoint = { ...ref };
    this.pathDrag = { ref: { ...ref }, gesture: new PathEditGesture(this.dispatcher, { ...this.base(project.id),
      iconId: icon.id, nodeId: node.id }) };
  }

  /** `dx`/`dy` are in the path's local units from the drag start; points snap to the 0.5 grid within `tolerance`. */
  updatePathDrag(dx: number, dy: number, tolerance: number): void {
    const drag = this.pathDrag;
    if (!drag) return;
    const snapped = snapPointToGrid([dx, dy], [0.5, 0.5], [0, 0], tolerance).point;
    drag.gesture.update(movePointEdits(drag.gesture.basePath, drag.ref, quantize(snapped[0]), quantize(snapped[1])));
  }

  cancelPathDrag(): void { this.pathDrag?.gesture.cancel(); this.pathDrag = null; }

  async finishPathDrag(): Promise<void> {
    const drag = this.pathDrag;
    this.pathDrag = null;
    const id = this.project?.id;
    if (drag && id) await this.commitGesture(drag.gesture, id);
  }

  beginDrag(nodeId: string): void {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon || !this.writable) return;
    if (!this.selection.snapshot.nodeIds.includes(nodeId)) this.select(nodeId);
    this.drag = new TransformGesture(this.dispatcher, { ...this.base(project.id),
      iconId: icon.id, nodeIds: this.selection.snapshot.nodeIds });
  }

  updateDrag(dx: number, dy: number, tolerance: number): void {
    if (!this.drag) return;
    const snapped = snapPointToGrid([dx, dy], [1, 1], [0, 0], tolerance).point;
    const q = (value: number): number => Math.round(value * 1000) / 1000;
    this.drag.update([1, 0, 0, 1, q(snapped[0]), q(snapped[1])]);
  }

  cancelDrag(): void { this.drag?.cancel(); this.drag = null; }

  private async commitGesture(gesture: TransformGesture | PathEditGesture, projectId: string): Promise<void> {
    if (this.idleCompaction) clearTimeout(this.idleCompaction);
    this.idleCompaction = null;
    const before = this.dispatcher.revision;
    if (!gesture.commit()) { await this.scheduleCompaction(projectId); return; }
    const entry = this.dispatcher.journal.at(-1)!;
    const write = this.repository.append(projectId, before, this.dispatcher.revision, entry);
    this.pendingSave = write;
    try {
      await write;
      if (this.lock?.mode === 'writer') this.lock.publishRevision(this.dispatcher.revision);
      this.saveStatus = this.savedStatus();
      this.error = '';
    } catch (error) {
      const row = await this.repository.load(projectId);
      this.dispatcher = row ? ProjectDispatcher.replay(row.snapshot, row.journal, row.checkpoint) : new ProjectDispatcher();
      await this.scheduleCompaction(projectId);
      throw error;
    } finally {
      if (this.pendingSave === write) this.pendingSave = null;
    }
    await this.scheduleCompaction(projectId);
  }

  async finishDrag(): Promise<void> {
    const gesture = this.drag;
    this.drag = null;
    const id = this.project?.id;
    if (gesture && id) await this.commitGesture(gesture, id);
  }

  async translateSelected(dx: number, dy: number): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    const nodeIds = this.selection.snapshot.nodeIds;
    if (!project || !icon || !nodeIds.length || !this.writable) return;
    const gesture = new TransformGesture(this.dispatcher, { ...this.base(project.id), iconId: icon.id, nodeIds });
    gesture.update([1, 0, 0, 1, dx, dy]);
    await this.commitGesture(gesture, project.id);
  }

  async setPosition(x: number, y: number): Promise<void> {
    const node = this.selectedNode;
    const position = this.position;
    const project = this.project;
    const icon = this.icon;
    if (!node || !position || !project || !icon || node.locked) throw new TypeError('Select an unlocked layer');
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError('Position must be finite');
    const matrix = quantizeMatrix([1, 0, 0, 1, x - position[0], y - position[1]]);
    const gesture = new TransformGesture(this.dispatcher, { ...this.base(project.id),
      iconId: icon.id, nodeIds: [node.id] });
    gesture.update(matrix);
    await this.commitGesture(gesture, project.id);
  }

  async setLayerVisible(nodeId: string, visible: boolean): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon || !this.writable) throw new TypeError('Project is read only');
    await this.persist({ ...this.base(project.id), type: 'node.update',
      payload: { iconId: icon.id, nodeId, ops: [{ op: 'setVisible', value: visible }] } });
  }

  async setLayerLocked(nodeId: string, locked: boolean): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon || !this.writable) throw new TypeError('Project is read only');
    await this.persist({ ...this.base(project.id), type: 'node.update',
      payload: { iconId: icon.id, nodeId, ops: [{ op: 'setLocked', value: locked }] } });
  }

  private async transformSelectedAroundCenter(a: number, b: number, c: number, d: number): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    const node = this.selectedNode;
    if (!project || !icon || !node || node.locked || !this.writable) throw new TypeError('Select an unlocked layer');
    const bounds = nodeGeometryBounds(project, node);
    if (!bounds) throw new TypeError('Selected layer has no visible geometry');
    const x = (bounds.minX + bounds.maxX) / 2;
    const y = (bounds.minY + bounds.maxY) / 2;
    const matrix = quantizeMatrix([a, b, c, d, x - a * x - c * y, y - b * x - d * y]);
    const gesture = new TransformGesture(this.dispatcher, { ...this.base(project.id),
      iconId: icon.id, nodeIds: [node.id] });
    gesture.update(matrix);
    await this.commitGesture(gesture, project.id);
  }

  async scaleSelected(percent: number): Promise<void> {
    if (!Number.isFinite(percent) || percent <= 0 || percent > 1000) {
      throw new TypeError('Scale percent must be greater than 0 and at most 1000');
    }
    const factor = percent / 100;
    await this.transformSelectedAroundCenter(factor, 0, 0, factor);
  }

  async rotateSelected(degrees: number): Promise<void> {
    if (!Number.isFinite(degrees) || Math.abs(degrees) > 360) {
      throw new TypeError('Rotation must be between -360 and 360 degrees');
    }
    const radians = degrees * Math.PI / 180;
    const cosine = Math.cos(radians);
    const sine = Math.sin(radians);
    await this.transformSelectedAroundCenter(cosine, sine, -sine, cosine);
  }

  async flipSelected(axis: 'horizontal' | 'vertical'): Promise<void> {
    await this.transformSelectedAroundCenter(axis === 'horizontal' ? -1 : 1, 0,
      0, axis === 'vertical' ? -1 : 1);
  }

  async layoutSelected(kind: 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom'
    | 'distribute-x' | 'distribute-y'): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    const ids = this.selection.snapshot.nodeIds;
    if (!project || !icon || !this.writable || !this.canLayoutSelection) {
      throw new TypeError('Select at least two unlocked visible layers');
    }
    if (kind.startsWith('distribute') && ids.length < 3) throw new TypeError('Select at least three layers to distribute');
    const entries = ids.map(nodeId => {
      const node = icon.nodes.find(node => node.id === nodeId)!;
      const bounds = nodeGeometryBounds(project, node);
      if (!bounds) throw new TypeError('Selected layer has no visible geometry');
      return { nodeId, bounds, centerX: (bounds.minX + bounds.maxX) / 2,
        centerY: (bounds.minY + bounds.maxY) / 2 };
    });
    const left = Math.min(...entries.map(entry => entry.bounds.minX));
    const right = Math.max(...entries.map(entry => entry.bounds.maxX));
    const top = Math.min(...entries.map(entry => entry.bounds.minY));
    const bottom = Math.max(...entries.map(entry => entry.bounds.maxY));
    const moves = new Map<string, [number, number]>();
    if (kind === 'distribute-x' || kind === 'distribute-y') {
      const horizontal = kind === 'distribute-x';
      const ordered = [...entries].sort((a, b) => horizontal
        ? a.centerX - b.centerX : a.centerY - b.centerY);
      const start = horizontal ? ordered[0]!.centerX : ordered[0]!.centerY;
      const end = horizontal ? ordered.at(-1)!.centerX : ordered.at(-1)!.centerY;
      ordered.forEach((entry, index) => {
        const current = horizontal ? entry.centerX : entry.centerY;
        const delta = start + (end - start) * index / (ordered.length - 1) - current;
        moves.set(entry.nodeId, horizontal ? [delta, 0] : [0, delta]);
      });
    } else {
      for (const entry of entries) {
        const dx = kind === 'left' ? left - entry.bounds.minX
          : kind === 'right' ? right - entry.bounds.maxX
            : kind === 'center-x' ? (left + right) / 2 - entry.centerX : 0;
        const dy = kind === 'top' ? top - entry.bounds.minY
          : kind === 'bottom' ? bottom - entry.bounds.maxY
            : kind === 'center-y' ? (top + bottom) / 2 - entry.centerY : 0;
        moves.set(entry.nodeId, [dx, dy]);
      }
    }
    const transforms = entries.map(entry => {
      const [dx, dy] = moves.get(entry.nodeId)!;
      return { nodeId: entry.nodeId,
        matrix: quantizeMatrix([1, 0, 0, 1, dx, dy]) as MatrixV1 };
    }).filter(entry => entry.matrix[4] !== 0 || entry.matrix[5] !== 0);
    if (!transforms.length) return;
    await this.persist({ ...this.base(project.id), type: 'selection.transformMany',
      payload: { iconId: icon.id, transforms } });
  }

  async moveRight(): Promise<void> { await this.translateSelected(1, 0); }

  async undo(): Promise<void> {
    const project = this.project;
    if (project) await this.persist({ ...this.base(project.id), type: 'history.undo', payload: {} });
  }

  async redo(): Promise<void> {
    const project = this.project;
    if (project) await this.persist({ ...this.base(project.id), type: 'history.redo', payload: {} });
  }

  exportSvg(): void {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon) return;
    const bytes = compileSvgProfile(project, 'web-svg').artifacts[`${icon.name}.svg`];
    if (!bytes) throw new TypeError('SVG artifact missing');
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/svg+xml' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${icon.name}.svg`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  async downloadProject(): Promise<void> {
    const project = this.project;
    if (!project) throw new TypeError('No project to download');
    await downloadProjectFile(project, await this.repository.loadOriginals(project.id));
  }

  async saveProject(forcePicker = false): Promise<void> {
    const project = this.project;
    if (!project) throw new TypeError('No project to save');
    if (!this.writable || this.recovery) throw new TypeError('Project is read only until recovery is complete');
    const handle = (!forcePicker && this.fileSavedProjectId === project.id ? this.fileHandle : null)
      ?? await pickProjectFileHandle(project.name);
    const attachments = await this.repository.loadOriginals(project.id);
    const saved = await saveProjectFile(project, handle
      ? { handle, attachments }
      : { picker: async () => undefined, attachments });
    if (this.project?.id === project.id) {
      this.fileHandle = saved.method === 'file' ? saved.handle : null;
      this.fileSavedProjectId = project.id;
      this.fileSavedRevision = saved.revision;
      this.unboundCopyId = null;
      this.notice = '';
      this.saveStatus = this.savedStatus();
      this.onChanged?.();
    }
  }

  async downloadSprite(): Promise<void> {
    const project = this.project;
    if (!project) throw new TypeError('No project to export');
    const build = compileSpriteProfile(project, 'web-sprite');
    const filename = `${project.name.replace(/[^A-Za-z0-9 _.-]/g, '_').slice(0, 110) || 'project'}-sprite.zip`;
    await downloadBuildArchive(filename, build.artifacts, build.manifestBytes);
  }

  async planExport(target: ExportTarget, advanced: ExportAdvanced): Promise<ExportPlan> {
    const project = this.project;
    if (!project) throw new TypeError('No project to export');
    const originals = target === 'project' ? await this.repository.loadOriginals(project.id) : {};
    const attachmentBytes = Object.values(originals).reduce((sum, bytes) => sum + bytes.length, 0);
    return planExportWith(project, target, advanced, attachmentBytes, compileInWorker);
  }

  /**
   * Font Lab (WU-32): the profile edit is one journalled `exportProfile.upsert`. Skipped when nothing changed, so undo
   * history stays free of no-op entries.
   */
  async saveFontProfile(options: FontOptions): Promise<void> {
    const project = this.project;
    if (!project) throw new TypeError('Create a project first');
    const existing = fontProfileOf(project);
    if (existing && JSON.stringify(existing.options) === JSON.stringify(options)) return;
    await this.persist({ ...this.base(project.id), type: 'exportProfile.upsert', payload: { profile: fontProfileFor(project, options) } });
  }

  /** The selected icon's ready-made motion (spin, pulse, bounce, draw-on); `null` removes it. One undo step. */
  async setIconMotion(motion: IconMotionV1 | null): Promise<void> {
    const project = this.project;
    const icon = this.icon;
    if (!project || !icon) throw new TypeError('Add an icon first');
    if (motion && (!Number.isInteger(motion.durationMs) || motion.durationMs < 200 || motion.durationMs > 10000)) {
      throw new TypeError('Enter a duration from 200 to 10000 milliseconds');
    }
    if (JSON.stringify(icon.motion ?? null) === JSON.stringify(motion)) return;
    await this.persist({ ...this.base(project.id), type: 'icon.updateMetadata',
      payload: { iconId: icon.id, patch: { motion: motion === null ? null : { ...motion } } } });
  }

  /** One icon's glyph mapping (codepoint, glyph name, ligature, advance, left bearing); `null` clears it. One undo step. */
  async setIconFont(iconId: string, font: IconFont | null): Promise<void> {
    const project = this.project;
    const icon = project?.icons.find(candidate => candidate.id === iconId);
    if (!project || !icon) throw new TypeError('That icon no longer exists');
    if (JSON.stringify(icon.font ?? null) === JSON.stringify(font)) return;
    if (font === null && icon.font === undefined) return;
    await this.persist({ ...this.base(project.id), type: 'icon.updateMetadata', payload: { iconId, patch: { font: font === null ? null : structuredClone(font) } } });
  }

  /**
   * Persists auto-assigned codepoints (and the font profile when the project has none) as ONE journalled transaction, so
   * later builds are stable and adding icons never renumbers (UX_FLOWS "Font Lab"). Variant glyphs have no persisted
   * codepoint: font metadata is per icon in the schema, so they keep the deterministic name-order assignment.
   */
  async persistFontCodepoints(assigned: Record<string, number>): Promise<boolean> {
    const project = this.project;
    if (!project || !this.writable || this.recovery) return false;
    const commands: CommandEnvelopeV1[] = [];
    const next = () => ({ ...this.base(project.id), expectedRevision: this.dispatcher.revision + commands.length });
    if (!fontProfileOf(project)) {
      commands.push({ ...next(), type: 'exportProfile.upsert', payload: { profile: fontProfileFor(project, fontOptionsOf(project)) } });
    }
    for (const [iconId, codepoint] of Object.entries(assigned)) {
      const icon = project.icons.find(candidate => candidate.id === iconId);
      if (!icon || icon.font?.codepoint !== undefined) continue;
      commands.push({ ...next(), type: 'icon.updateMetadata', payload: { iconId, patch: { font: { ...icon.font, codepoint } } } });
    }
    if (!commands.length) return false;
    await this.persistTransaction(commands);
    return true;
  }

  /** The file a download or a share gets. Re-plans at call time, so a stale dialog can never export an out-of-date build. */
  async buildExport(target: ExportTarget, advanced: ExportAdvanced): Promise<{ filename: string; bytes: Uint8Array }> {
    let plan = await this.planExport(target, advanced);
    if (plan.error) throw new TypeError(plan.error);
    if (target === 'font' && plan.assignedCodepoints && await this.persistFontCodepoints(plan.assignedCodepoints)) {
      // Rebuild from the persisted project so the package's manifest hash matches what `iconforge compile --check` sees.
      plan = await this.planExport(target, advanced);
      if (plan.error) throw new TypeError(plan.error);
    }
    if (target !== 'project') return { filename: plan.filename, bytes: plan.archive! };
    const project = this.project!;
    let file = { filename: plan.filename, bytes: new Uint8Array() as Uint8Array };
    await saveProjectFile(project, { attachments: await this.repository.loadOriginals(project.id),
      download: async (filename, bytes) => { file = { filename, bytes }; } });
    return file;
  }

  async downloadExport(target: ExportTarget, advanced: ExportAdvanced): Promise<void> {
    const file = await this.buildExport(target, advanced);
    await downloadArchiveBytes(file.filename, file.bytes);
  }

  pickProjectToOpen(): ReturnType<typeof pickProjectFileToOpen> { return pickProjectFileToOpen(); }

  async openProjectFile(bytes: Uint8Array, handle: WritableProjectHandle | null = null): Promise<void> {
    const opened = await openProjectArchive(bytes);
    if (opened.mode !== 'read-write') throw new TypeError(`project-archive.${opened.reason}`);
    await this.pendingSave;
    const collision = await this.repository.load(opened.project.id);
    const project = collision ? { ...opened.project, id: uuidV7() } : opened.project;
    this.fileHandle = null;
    this.fileSavedProjectId = null;
    this.fileSavedRevision = null;
    this.unboundCopyId = null;
    await this.repository.insertArchive(project, opened.attachments);
    await this.openLock(project.id);
    localStorage.setItem(POINTER, project.id);
    this.selection.clear();
    this.currentIconId = project.icons[0]?.id ?? null;
    this.loadRow((await this.repository.load(project.id))!);
    if (collision) {
      // No file is bound, so the chip must not claim "Saved to file"; the next Save to file asks where to save.
      this.unboundCopyId = project.id;
      this.saveStatus = this.savedStatus();
      this.notice = 'This project was already in this browser, so the file opened as a copy. Save to file will ask where to save.';
    } else {
      // The journal now equals the file just opened, so the chip reads "Saved to file" until the next edit.
      this.fileSavedProjectId = project.id;
      this.fileSavedRevision = this.project?.revision ?? null;
      this.fileHandle = handle;
      this.saveStatus = this.savedStatus();
      this.notice = opened.migratedFrom
        ? `Restored from project file. It was saved in format ${opened.migratedFrom}; saving to file writes format ${opened.project.schemaVersion}, which older IconForge versions open read only.`
        : 'Restored from project file';
    }
    this.recoveredChanges = null;
    this.storageDurability = null;
    void this.refreshStorageDurability(project.id, false);
    this.onChanged?.();
  }

  async close(): Promise<void> {
    if (this.idleCompaction) clearTimeout(this.idleCompaction);
    await this.pendingSave;
    await this.compaction;
    this.unsubscribeMode?.();
    await this.lock?.close();
    this.repository.close();
  }
}
