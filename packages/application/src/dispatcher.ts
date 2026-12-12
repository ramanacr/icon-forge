import { assertProject, canonicalJson, CURRENT_SCHEMA_VERSION, openProjectDocument, type ProjectV1 } from '@iconforge/project-model';
import { applyProjectCommand, assertCommandEnvelope, type CommandEnvelopeV1, type HandlerResult, type StructuralPatch } from '@iconforge/commands';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { applyPatches } from './patches.js';

export type CommandResult = HandlerResult['result'];
export interface Transaction { patches: StructuralPatch[]; inversePatches: StructuralPatch[] }
export interface DispatcherCheckpoint {
  revision: number;
  projectHash: string;
  undo: Transaction[];
  redo: Transaction[];
  results: [string, CommandResult][];
  checksum: string;
}
export interface JournalEntry {
  command: CommandEnvelopeV1;
  patches: StructuralPatch[];
  inversePatches: StructuralPatch[];
  /** Present on the 2nd..nth entry of a multi-command transaction: undo/redo treat the run as one unit. */
  joinsPrevious?: true;
  checksum: string;
}

/** Non-interactive actors (AC principle 4) whose batch/destructive applies need a confirmed dry-run. */
export const NON_INTERACTIVE_ACTORS: readonly CommandEnvelopeV1['actor']['kind'][] = ['cli', 'mcp', 'webmcp', 'ai-proposal'];
/** Batch and destructive command types covered by the default confirmation policy. */
export const CONFIRMATION_REQUIRED_COMMANDS: readonly CommandEnvelopeV1['type'][] = ['set.applyStyle', 'icon.remove',
  'node.remove', 'node.boolean', 'node.outlineStroke', 'node.reshapeFill', 'source.replaceIcon', 'token.remove', 'variant.remove', 'component.remove', 'exportProfile.remove', 'icon.addFromRecipe', 'icon.applyRecipe'];
export const DRY_RUN_CONFIRMATION_WINDOW_MS = 10 * 60 * 1000;

export interface DispatcherOptions {
  /** Host clock used only by the confirmation policy; handlers never read time. */
  now?: () => number;
}

export interface DryRunRecord { commandId: string; type: string; payloadHash: string; revision: number; at: number; actor: string }
export interface RecoveryDiagnostic { severity: 'warning'; code: 'journal.corrupt-tail'; message: string }

function hashCanonical(value: unknown): string {
  return bytesToHex(sha256(new TextEncoder().encode(canonicalJson(value))));
}

function checksum(entry: Omit<JournalEntry, 'checksum'>): string {
  return hashCanonical(entry);
}

/** A whole-project value saved by an older build, upgraded with the same pure steps as an opened file; anything else as is. */
function upgradeDocument<T>(value: T): T {
  if (typeof value !== 'object' || value === null || !('schemaVersion' in value) || value.schemaVersion === CURRENT_SCHEMA_VERSION) return value;
  try {
    const opened = openProjectDocument(value);
    return opened.mode === 'read-write' ? opened.project as T : value;
  } catch { return value; }
}

function upgradePatches(patches: StructuralPatch[]): StructuralPatch[] {
  return patches.map(patch => patch.op === 'replace' && patch.path.length === 0
    ? { ...patch, before: upgradeDocument(patch.before), after: upgradeDocument(patch.after) } : patch);
}

/**
 * Upgrades a project saved in this browser by an older build (schema 1.0) so that it replays under the current schema.
 * Only the snapshot and whole-project patches (from `project.create`) carry the version; each is upgraded with the pure
 * file migrations and the hashes covering it are recomputed. A checkpoint or journal entry whose stored hash is already
 * wrong is left untouched, so replay still reports damage exactly where it did before.
 */
export function upgradeStoredProject<T extends { snapshot: ProjectV1 | null; journal: JournalEntry[]; checkpoint?: DispatcherCheckpoint }>(row: T): T {
  const snapshot = upgradeDocument(row.snapshot);
  let changed = snapshot !== row.snapshot;
  let checkpoint = row.checkpoint;
  if (checkpoint && snapshot !== row.snapshot) {
    const { checksum: stored, ...payload } = checkpoint;
    if (hashCanonical(payload) === stored && payload.projectHash === hashCanonical(row.snapshot)) {
      const undo = payload.undo.map(item => ({ patches: upgradePatches(item.patches), inversePatches: upgradePatches(item.inversePatches) }));
      const redo = payload.redo.map(item => ({ patches: upgradePatches(item.patches), inversePatches: upgradePatches(item.inversePatches) }));
      const next = { ...payload, projectHash: hashCanonical(snapshot), undo, redo };
      checkpoint = { ...next, checksum: hashCanonical(next) };
    }
  }
  const journal: JournalEntry[] = [];
  let intact = true;
  for (const entry of row.journal) {
    const { checksum: stored, ...payload } = entry;
    intact &&= checksum(payload) === stored;
    if (!intact) { journal.push(entry); continue; }
    const next = { ...payload, patches: upgradePatches(entry.patches), inversePatches: upgradePatches(entry.inversePatches) };
    if (canonicalJson(next) === canonicalJson(payload)) { journal.push(entry); continue; }
    journal.push({ ...next, checksum: checksum(next) });
    changed = true;
  }
  changed ||= checkpoint !== row.checkpoint;
  if (!changed) return row;
  return { ...row, snapshot, journal, ...(checkpoint ? { checkpoint } : {}) };
}

/** In-memory application boundary; repository adapters persist snapshots and journal. */
export class ProjectDispatcher {
  private current: ProjectV1 | null;
  private currentRevision: number;
  private readonly entries: JournalEntry[] = [];
  private readonly results = new Map<string, CommandResult>();
  private readonly undoStack: Transaction[] = [];
  private readonly redoStack: Transaction[] = [];
  private readonly dryRuns = new Map<string, DryRunRecord>();
  private readonly now: () => number;
  readonly recoveryDiagnostics: RecoveryDiagnostic[] = [];

  constructor(snapshot: ProjectV1 | null = null, checkpoint?: DispatcherCheckpoint, options: DispatcherOptions = {}) {
    this.now = options.now ?? Date.now;
    this.current = snapshot === null ? null : assertProject(structuredClone(snapshot));
    this.currentRevision = snapshot?.revision ?? 0;
    if (checkpoint) {
      const { checksum: storedChecksum, ...payload } = checkpoint;
      if (!snapshot || checkpoint.revision !== snapshot.revision
        || checkpoint.projectHash !== hashCanonical(snapshot)
        || !Array.isArray(checkpoint.undo) || !Array.isArray(checkpoint.redo)
        || !Array.isArray(checkpoint.results) || hashCanonical(payload) !== storedChecksum) {
        throw new TypeError('checkpoint.invalid');
      }
      const keys = new Set<string>();
      for (const [id, result] of checkpoint.results) {
        if (keys.has(id) || result.commandId !== id) throw new TypeError('checkpoint.invalid');
        keys.add(id);
        this.results.set(id, structuredClone(result));
      }
      this.undoStack.push(...structuredClone(checkpoint.undo));
      this.redoStack.push(...structuredClone(checkpoint.redo));
    }
  }

  get project(): ProjectV1 | null { return this.current === null ? null : structuredClone(this.current); }
  get journal(): readonly JournalEntry[] { return structuredClone(this.entries); }
  get journalLength(): number { return this.entries.length; }
  get revision(): number { return this.currentRevision; }

  /**
   * Unexpired dry-run confirmation records, for adapters whose process ends between the dry run and the apply (the
   * CLI). Restoring them is the host's explicit act; the policy window and same-revision rules still apply.
   */
  exportDryRuns(): DryRunRecord[] {
    const now = this.now();
    return [...this.dryRuns].filter(([, record]) => now - record.at <= DRY_RUN_CONFIRMATION_WINDOW_MS)
      .map(([commandId, record]) => ({ ...record, commandId }));
  }

  restoreDryRuns(records: readonly DryRunRecord[]): void {
    for (const { commandId, ...record } of records) this.dryRuns.set(commandId, { ...record, commandId });
  }

  checkpoint(): DispatcherCheckpoint {
    if (!this.current) throw new TypeError('checkpoint.no-project');
    const payload = { revision: this.currentRevision, projectHash: hashCanonical(this.current),
      undo: structuredClone(this.undoStack), redo: structuredClone(this.redoStack),
      results: structuredClone([...this.results]) };
    return { ...payload, checksum: hashCanonical(payload) };
  }

  dispatch(command: CommandEnvelopeV1): CommandResult {
    return this.dispatchOne(command, { enforcePolicy: true, joinsPrevious: false });
  }

  /**
   * One user gesture made of several commands: all apply or none do, each is journalled (one revision per
   * command, preserving the append-only journal contract), and undo/redo treat the run as a single transaction.
   */
  dispatchTransaction(commands: readonly CommandEnvelopeV1[]): CommandResult[] {
    if (commands.length === 0) throw new TypeError('transaction.empty');
    for (const command of commands) assertCommandEnvelope(command);
    if (new Set(commands.map(command => command.commandId)).size !== commands.length) throw new TypeError('transaction.duplicate-command');
    const dryRun = commands[0]!.dryRun === true;
    if (commands.some(command => (command.dryRun === true) !== dryRun)) throw new TypeError('transaction.mixed-dry-run');
    if (commands.some(command => command.type === 'history.undo' || command.type === 'history.redo')) {
      throw new TypeError('transaction.history-unsupported');
    }
    const seen = commands.filter(command => this.results.has(command.commandId));
    if (!dryRun && seen.length === commands.length) return commands.map(command => structuredClone(this.results.get(command.commandId)!));
    if (!dryRun && seen.length) throw new TypeError('transaction.partially-applied');
    // Validate the whole run on a scratch dispatcher first so a late failure leaves no trace.
    const scratch = new ProjectDispatcher(this.current === null ? null : { ...this.current, revision: this.currentRevision },
      undefined, { now: this.now });
    scratch.currentRevision = this.currentRevision;
    for (const [id, record] of this.dryRuns) scratch.dryRuns.set(id, record);
    const results = commands.map(command =>
      scratch.dispatchOne({ ...command, dryRun: false }, { enforcePolicy: !dryRun, joinsPrevious: false }));
    if (dryRun) {
      const at = this.now();
      return commands.map((command, index) => {
        this.dryRuns.set(command.commandId, { commandId: command.commandId, type: command.type, payloadHash: hashCanonical(command.payload),
          revision: this.currentRevision + index, at, actor: command.actor.kind });
        return { ...results[index]!, status: 'dry-run' as const, revision: this.currentRevision + index };
      });
    }
    return commands.map((command, index) => this.dispatchOne(command, { enforcePolicy: true, joinsPrevious: index > 0 }));
  }

  private enforceConfirmation(command: CommandEnvelopeV1): void {
    if (command.dryRun || !NON_INTERACTIVE_ACTORS.includes(command.actor.kind)
      || !CONFIRMATION_REQUIRED_COMMANDS.includes(command.type)) return;
    if (command.confirmsDryRun === undefined) throw new TypeError('confirmation.required');
    const record = this.dryRuns.get(command.confirmsDryRun);
    if (!record) throw new TypeError('confirmation.unknown-dry-run');
    if (this.now() - record.at > DRY_RUN_CONFIRMATION_WINDOW_MS) throw new TypeError('confirmation.expired');
    if (command.expectedRevision === undefined || command.expectedRevision !== record.revision
      || record.revision !== this.currentRevision) throw new TypeError('confirmation.revision-mismatch');
    if (record.type !== command.type || record.payloadHash !== hashCanonical(command.payload)
      || record.actor !== command.actor.kind) throw new TypeError('confirmation.command-mismatch');
  }

  private dispatchOne(command: CommandEnvelopeV1, options: { enforcePolicy: boolean; joinsPrevious: boolean }): CommandResult {
    assertCommandEnvelope(command);
    if (!command.dryRun) {
      const previous = this.results.get(command.commandId);
      if (previous) return structuredClone(previous);
    }
    if (command.expectedRevision !== undefined && command.expectedRevision !== this.currentRevision) {
      throw new TypeError('revision.conflict');
    }
    if (options.enforcePolicy) this.enforceConfirmation(command);
    if (command.type === 'history.undo' || command.type === 'history.redo') {
      const undo = command.type === 'history.undo';
      const source = undo ? this.undoStack : this.redoStack;
      const destination = undo ? this.redoStack : this.undoStack;
      const transaction = source.at(-1);
      if (!transaction) throw new TypeError('history.empty');
      const patches = undo ? transaction.inversePatches : transaction.patches;
      const changed = applyPatches(this.current, patches);
      const result: CommandResult = {
        commandId: command.commandId, status: command.dryRun ? 'dry-run' : 'applied',
        revision: command.dryRun ? this.currentRevision : this.currentRevision + 1,
        changedIds: [command.projectId],
        patchSummary: { added: this.current === null && changed !== null ? 1 : 0,
          updated: this.current !== null && changed !== null ? 1 : 0,
          removed: this.current !== null && changed === null ? 1 : 0, iconsAffected: [] },
        diagnostics: [],
      };
      if (!command.dryRun) {
        this.currentRevision++;
        this.current = changed === null ? null : assertProject({ ...changed, revision: this.currentRevision });
        source.pop();
        destination.push(transaction);
        this.record(command, result, patches, undo ? transaction.patches : transaction.inversePatches);
      }
      return structuredClone(result);
    }
    const applied = applyProjectCommand(this.current, command);
    if (command.dryRun) {
      this.dryRuns.set(command.commandId, { commandId: command.commandId, type: command.type, payloadHash: hashCanonical(command.payload),
        revision: this.currentRevision, at: this.now(), actor: command.actor.kind });
      return { ...applied.result, revision: this.currentRevision, status: 'dry-run' };
    }
    this.currentRevision++;
    this.current = assertProject({ ...applied.project, revision: this.currentRevision });
    const previous = this.undoStack.at(-1);
    if (options.joinsPrevious) {
      if (!previous) throw new TypeError('transaction.join-without-start');
      this.undoStack[this.undoStack.length - 1] = { patches: [...previous.patches, ...applied.patches],
        inversePatches: [...applied.inversePatches, ...previous.inversePatches] };
    } else {
      this.undoStack.push({ patches: applied.patches, inversePatches: applied.inversePatches });
    }
    this.redoStack.length = 0;
    const result = { ...applied.result, revision: this.currentRevision };
    this.record(command, result, applied.patches, applied.inversePatches, options.joinsPrevious);
    return structuredClone(result);
  }

  private record(command: CommandEnvelopeV1, result: CommandResult, patches: StructuralPatch[],
    inversePatches: StructuralPatch[], joinsPrevious = false): void {
    const entry = structuredClone({ command, patches, inversePatches, ...(joinsPrevious ? { joinsPrevious: true as const } : {}) });
    this.entries.push({ ...entry, checksum: checksum(entry) });
    this.results.set(command.commandId, structuredClone(result));
  }

  static replay(snapshot: ProjectV1 | null, journal: readonly JournalEntry[],
    checkpoint?: DispatcherCheckpoint): ProjectDispatcher {
    const dispatcher = new ProjectDispatcher(snapshot, checkpoint);
    for (const [index, entry] of journal.entries()) {
      try {
        const { checksum: storedChecksum, ...payload } = entry;
        if (checksum(payload) !== storedChecksum) throw new TypeError('Checksum mismatch');
        if (entry.joinsPrevious !== undefined && (entry.joinsPrevious !== true || index === 0 && !checkpoint)) {
          throw new TypeError('Journal transaction mismatch');
        }
        // Policy was enforced when the entry was first applied; dry-run confirmations are not journalled.
        dispatcher.dispatchOne(entry.command, { enforcePolicy: false, joinsPrevious: entry.joinsPrevious === true });
        const generated = dispatcher.entries.at(-1)!;
        if (canonicalJson(generated.patches) !== canonicalJson(entry.patches)
          || canonicalJson(generated.inversePatches) !== canonicalJson(entry.inversePatches)) {
          throw new TypeError('Journal patch mismatch');
        }
      } catch {
        const recovered = ProjectDispatcher.replay(snapshot, journal.slice(0, index), checkpoint);
        recovered.recoveryDiagnostics.push({ severity: 'warning', code: 'journal.corrupt-tail', message: `Journal truncated at entry ${index}` });
        return recovered;
      }
    }
    return dispatcher;
  }

  /** Reconstruct visible state from checked patches when the history checkpoint is unusable. */
  static salvage(snapshot: ProjectV1 | null, journal: readonly JournalEntry[]):
    { project: ProjectV1 | null; validLength: number; corruptTail: boolean } {
    let project = snapshot === null ? null : assertProject(structuredClone(snapshot));
    let revision = snapshot?.revision ?? 0;
    const projectId = snapshot?.id ?? journal[0]?.command.projectId;
    const seen = new Set<string>();
    for (const [index, entry] of journal.entries()) {
      try {
        const { checksum: storedChecksum, ...payload } = entry;
        if (checksum(payload) !== storedChecksum) throw new TypeError('Checksum mismatch');
        assertCommandEnvelope(entry.command);
        if (entry.command.projectId !== projectId || entry.command.dryRun || seen.has(entry.command.commandId)
          || (entry.command.expectedRevision !== undefined && entry.command.expectedRevision !== revision)) {
          throw new TypeError('Journal command mismatch');
        }
        const changed = applyPatches(project, entry.patches);
        const next = changed === null ? null : assertProject({ ...changed, revision: revision + 1 });
        const reversed = applyPatches(next, entry.inversePatches);
        const prior = reversed === null ? null : { ...reversed, revision };
        if (canonicalJson(prior) !== canonicalJson(project)) throw new TypeError('Journal inverse mismatch');
        project = next;
        revision++;
        seen.add(entry.command.commandId);
      } catch {
        return { project, validLength: index, corruptTail: true };
      }
    }
    return { project, validLength: journal.length, corruptTail: false };
  }
}
