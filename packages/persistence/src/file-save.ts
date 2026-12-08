import type { ProjectV1 } from '@iconforge/project-model';
import { zipSync, type Zippable } from 'fflate';
import { encodeProjectArchive } from './project-archive.js';

export interface WritableProjectHandle {
  createWritable(): Promise<{ write(bytes: Uint8Array): Promise<void>; close(): Promise<void> }>;
}

export interface FileSaveOptions {
  handle?: WritableProjectHandle;
  picker?: (suggestedName: string) => Promise<WritableProjectHandle | undefined>;
  download?: (filename: string, bytes: Uint8Array) => Promise<void>;
  attachments?: Record<string, Uint8Array>;
}

export type FileSaveResult =
  | { method: 'file'; handle: WritableProjectHandle; revision: number }
  | { method: 'download'; revision: number };

function nativePicker(): FileSaveOptions['picker'] {
  const browser = globalThis as typeof globalThis & {
    showSaveFilePicker?: (options: unknown) => Promise<WritableProjectHandle>;
  };
  if (!browser.showSaveFilePicker) return undefined;
  return name => browser.showSaveFilePicker!({ suggestedName: name,
    types: [{ description: 'IconForge project', accept: { 'application/zip': ['.iconproj'] } }],
  });
}

export interface OpenedProjectFile {
  bytes: Uint8Array;
  /** Present only when the browser granted write access, so later saves can write back to the same file. */
  handle: WritableProjectHandle | null;
}

interface OpenableHandle extends WritableProjectHandle {
  getFile(): Promise<{ size: number; arrayBuffer(): Promise<ArrayBuffer> }>;
  queryPermission?(descriptor: { mode: 'readwrite' }): Promise<string>;
  requestPermission?(descriptor: { mode: 'readwrite' }): Promise<string>;
}

/**
 * Native open with a retained handle (File System Access API). Returns `'unsupported'` when the picker does not
 * exist (caller falls back to the file input), `null` when the user cancels.
 */
export async function pickProjectFileToOpen(maxBytes = 64 * 1024 * 1024): Promise<OpenedProjectFile | 'unsupported' | null> {
  const browser = globalThis as typeof globalThis & {
    showOpenFilePicker?: (options: unknown) => Promise<OpenableHandle[]>;
  };
  if (!browser.showOpenFilePicker) return 'unsupported';
  let handles: OpenableHandle[];
  try {
    handles = await browser.showOpenFilePicker({ multiple: false, mode: 'readwrite',
      types: [{ description: 'IconForge project', accept: { 'application/zip': ['.iconproj'] } }] });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
  const handle = handles[0];
  if (!handle) return null;
  const file = await handle.getFile();
  if (file.size > maxBytes) throw new TypeError('project-archive.size-limit');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let writable = false;
  try {
    writable = (await handle.queryPermission?.({ mode: 'readwrite' })) === 'granted'
      || (await handle.requestPermission?.({ mode: 'readwrite' })) === 'granted';
  } catch { writable = false; }
  return { bytes, handle: writable ? handle : null };
}

function projectFilename(projectName: string): string {
  return `${projectName.replace(/[^A-Za-z0-9 _.-]/g, '_').slice(0, 120) || 'project'}.iconproj`;
}

/** The browser refused to show the save dialog (no user activation, blocked context); the user did not cancel. */
export class PickerRefusedError extends Error {
  override name = 'PickerRefusedError';
}

/**
 * A person needs time to see a dialog and dismiss it, while a browser that refuses the picker rejects at once.
 * Real Cancel is an AbortError that arrives later than this; SecurityError/NotAllowedError are always refusals.
 */
export const PICKER_CANCEL_MIN_MS = 300;

export function classifyPickerError(error: unknown, elapsedMs: number): 'cancelled' | 'refused' | 'other' {
  const name = error instanceof Error ? error.name : '';
  if (name === 'SecurityError' || name === 'NotAllowedError') return 'refused';
  if (name === 'AbortError') return elapsedMs < PICKER_CANCEL_MIN_MS ? 'refused' : 'cancelled';
  return 'other';
}

/** Start the native picker during the user's activation, before archive I/O. */
export async function pickProjectFileHandle(projectName: string): Promise<WritableProjectHandle | undefined> {
  const picker = nativePicker();
  if (!picker) return undefined;
  const started = Date.now();
  try { return await picker(projectFilename(projectName)); }
  catch (error) {
    if (classifyPickerError(error, Date.now() - started) === 'refused') throw new PickerRefusedError('save-dialog-refused');
    throw error;
  }
}

async function browserDownload(filename: string, bytes: Uint8Array): Promise<void> {
  const blob = new Blob([new Uint8Array(bytes)], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

/** Save a validated archive. A native handle remains bound for subsequent Ctrl/Cmd+S saves. */
export async function saveProjectFile(project: ProjectV1, options: FileSaveOptions = {}): Promise<FileSaveResult> {
  const filename = projectFilename(project.name);
  const picker = options.picker ?? (options.download ? undefined : nativePicker());
  const handle = options.handle ?? (picker ? await picker(filename) : undefined);
  const bytes = await encodeProjectArchive(project, options.attachments);
  if (handle) {
    const writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
    return { method: 'file', handle, revision: project.revision };
  }
  await (options.download ?? browserDownload)(filename, bytes);
  return { method: 'download', revision: project.revision };
}

/** Explicit backup action always downloads, including on browsers with a native picker. */
export async function downloadProjectFile(project: ProjectV1, attachments: Record<string, Uint8Array> = {}): Promise<void> {
  await saveProjectFile(project, { download: browserDownload, attachments });
}

/** Package trusted compiler artifacts and their manifest with stable entry metadata. */
export function encodeBuildArchive(artifacts: Record<string, Uint8Array>, manifest: Uint8Array): Uint8Array {
  if ('manifest.json' in artifacts) throw new TypeError('build-archive.path');
  const all: Record<string, Uint8Array> = { ...artifacts, 'manifest.json': manifest };
  const files: Zippable = {};
  for (const path of Object.keys(all).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(path)
      || path.split('/').some(part => part === '.' || part === '..' || !part)) throw new TypeError('build-archive.path');
    files[path] = all[path]!;
  }
  return zipSync(files, { mtime: new Date(1980, 0, 1), level: 9 });
}

/** Download an already packaged (and verified) build archive. */
export async function downloadArchiveBytes(filename: string, archive: Uint8Array): Promise<void> {
  await browserDownload(filename, archive);
}

export async function downloadBuildArchive(filename: string, artifacts: Record<string, Uint8Array>,
  manifest: Uint8Array): Promise<void> {
  await browserDownload(filename, encodeBuildArchive(artifacts, manifest));
}
