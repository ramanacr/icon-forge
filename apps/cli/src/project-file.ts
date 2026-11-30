import { readFile, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { encodeProjectArchive, openProjectArchive } from '@iconforge/persistence';
import type { ProjectV1 } from '@iconforge/project-model';
import type { DryRunRecord } from '@iconforge/application';
import { CliError } from './errors.js';
import { sha256Hex, writeFileAtomic } from './fs-util.js';

const MAX_PROJECT_BYTES = 64 * 1024 * 1024;

/** One `.iconproj` on disk: read once, then written atomically with a compare-and-swap on the bytes last seen. */
export class ProjectFile {
  project!: ProjectV1;
  attachments: Record<string, Uint8Array> = {};
  private sha: string | null = null;

  constructor(readonly path: string) {}

  async load(): Promise<this> {
    if ((await stat(this.path)).size > MAX_PROJECT_BYTES) throw new CliError('cli.project.size-limit');
    const bytes = await readFile(this.path);
    let opened: Awaited<ReturnType<typeof openProjectArchive>>;
    try { opened = await openProjectArchive(bytes); }
    catch (error) { throw new CliError('cli.project.invalid', 2, `cli.project.invalid: ${error instanceof Error ? error.message : String(error)}`); }
    if (opened.mode !== 'read-write') throw new CliError('cli.project.read-only', 2, `The project cannot be edited (${opened.reason})`);
    this.project = opened.project;
    this.attachments = opened.attachments;
    this.sha = sha256Hex(bytes);
    return this;
  }

  async save(project: ProjectV1, attachments: Record<string, Uint8Array>): Promise<void> {
    const bytes = await encodeProjectArchive(project, attachments);
    await writeFileAtomic(this.path, bytes, this.sha);
    this.sha = sha256Hex(bytes);
    this.project = project;
    this.attachments = attachments;
  }

  private get sidecar(): string { return join(dirname(this.path), `.${basename(this.path)}.dry-runs.json`); }

  /**
   * Confirmation tokens must outlive the dry-run process, so they are kept in a small sidecar next to the project. They
   * only help the policy's ordering guarantee (preview, then confirm); the 10 minute window, command, payload and
   * revision checks are still enforced by the dispatcher.
   */
  async loadDryRuns(): Promise<DryRunRecord[]> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.sidecar, 'utf8'));
      const records = (parsed as { projectId?: unknown; records?: unknown } | null);
      if (!records || records.projectId !== this.project.id || !Array.isArray(records.records)) return [];
      return (records.records as unknown[]).filter((record): record is DryRunRecord => {
        const r = record as Partial<DryRunRecord> | null;
        return !!r && typeof r.commandId === 'string' && typeof r.type === 'string' && typeof r.payloadHash === 'string'
          && typeof r.revision === 'number' && typeof r.at === 'number' && typeof r.actor === 'string';
      });
    } catch { return []; }
  }

  async saveDryRuns(records: readonly DryRunRecord[]): Promise<void> {
    if (records.length === 0) { await rm(this.sidecar, { force: true }); return; }
    await writeFileAtomic(this.sidecar, new TextEncoder().encode(JSON.stringify({ projectId: this.project.id, records })));
  }
}
