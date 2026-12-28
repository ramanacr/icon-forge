// The Draw screen's background picture (ADR-037, D2): a tracing aid. It never enters the project model, so no export, project file or
// recovery download can contain it. It is remembered per icon in this browser only (its own IndexedDB database) until it is removed.
import { MAX_BITMAP_FILE_BYTES, checkBitmapSize, describeTraceFailure, readBitmapSize, sniffBitmapType, type BitmapType } from '@iconforge/trace';
import type { ViewBox } from './draw-model.js';

export const BACKGROUND_DATABASE = 'iconforge-draw';
export const DEFAULT_BACKGROUND_OPACITY = 0.3;

/** The picture as picked. Written once; the settings change far more often, so they are stored apart. */
export interface PictureFile { name: string; type: BitmapType; bytes: ArrayBuffer; width: number; height: number }
export interface PictureSettings {
  /** 0.05 to 1. */
  opacity: number;
  /** 1 fits the picture inside the canvas. */
  scale: number;
  /** Offset of its centre from the canvas centre, in grid units. */
  x: number; y: number;
  visible: boolean;
}
export interface BackgroundPicture { file: PictureFile; settings: PictureSettings }

export const defaultPictureSettings = (): PictureSettings => ({ opacity: DEFAULT_BACKGROUND_OPACITY, scale: 1, x: 0, y: 0, visible: true });

/** The header checks of Trace image (20 MiB, PNG, JPEG or WebP by content, 4096 x 4096): the type, or a sentence saying why not. */
export function checkPictureBytes(bytes: Uint8Array): { type: BitmapType } | { error: string } {
  if (bytes.length > MAX_BITMAP_FILE_BYTES) return { error: describeTraceFailure('trace.file-too-large') };
  const type = sniffBitmapType(bytes);
  if (!type) return { error: describeTraceFailure('trace.type-unsupported') };
  const declared = readBitmapSize(bytes, type);
  const early = declared ? checkBitmapSize(declared.width, declared.height) : null;
  return early ? { error: describeTraceFailure(early) } : { type };
}

/** Check and decode a picked file. The header is read before any decoder sees it (no decompression bombs). */
export async function readPicture(file: Blob & { name: string }): Promise<{ picture: PictureFile } | { error: string }> {
  if (file.size > MAX_BITMAP_FILE_BYTES) return { error: describeTraceFailure('trace.file-too-large') };
  try {
    const bytes = await file.arrayBuffer();
    const checked = checkPictureBytes(new Uint8Array(bytes));
    if ('error' in checked) return checked;
    const bitmap = await createImageBitmap(new Blob([bytes], { type: checked.type }));
    const { width, height } = bitmap;
    bitmap.close();
    const late = checkBitmapSize(width, height);
    return late ? { error: describeTraceFailure(late) } : { picture: { name: file.name.slice(0, 255), type: checked.type, bytes, width, height } };
  } catch { return { error: describeTraceFailure('trace.decode-failed') }; }
}

/** Where the picture lies on the canvas, in viewBox-local units. */
export function pictureRect(viewBox: ViewBox, file: Pick<PictureFile, 'width' | 'height'>, settings: PictureSettings):
  { x: number; y: number; width: number; height: number } {
  const fit = Math.min(viewBox[2] / file.width, viewBox[3] / file.height) * settings.scale;
  const width = file.width * fit; const height = file.height * fit;
  const q = (value: number): number => Math.round(value * 1000) / 1000;
  return { x: q((viewBox[2] - width) / 2 + settings.x), y: q((viewBox[3] - height) / 2 + settings.y), width: q(width), height: q(height) };
}

/** Keep every setting inside its range (also for records read back from storage). */
export function clampSettings(settings: PictureSettings, viewBox: ViewBox): PictureSettings {
  const bound = (value: number, low: number, high: number, fallback: number): number =>
    Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : fallback;
  return { opacity: bound(settings.opacity, 0.05, 1, DEFAULT_BACKGROUND_OPACITY), scale: bound(settings.scale, 0.1, 5, 1),
    x: bound(settings.x, -viewBox[2], viewBox[2], 0), y: bound(settings.y, -viewBox[3], viewBox[3], 0), visible: settings.visible !== false };
}

export const pictureKey = (projectId: string, iconId: string): string => `${projectId}/${iconId}`;

/** Where pictures are kept between visits: two records per icon. */
export interface PictureBackend {
  read(key: string): Promise<{ file: PictureFile; settings: PictureSettings | undefined } | undefined>;
  write(key: string, change: { file?: PictureFile; settings?: PictureSettings }): Promise<void>;
  remove(key: string): Promise<void>;
}

/** Raw IndexedDB: two object stores in one small database, apart from the project database. */
export function indexedDbBackend(factory: IDBFactory = indexedDB): PictureBackend {
  const done = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  let opened: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => opened ??= (() => {
    const request = factory.open(BACKGROUND_DATABASE, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore('files'); request.result.createObjectStore('settings'); };
    return done(request);
  })();
  const run = async (mode: IDBTransactionMode, body: (files: IDBObjectStore, settings: IDBObjectStore) => void): Promise<void> => {
    const transaction = (await open()).transaction(['files', 'settings'], mode);
    const finished = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(transaction.error);
    });
    body(transaction.objectStore('files'), transaction.objectStore('settings'));
    await finished;
  };
  return {
    async read(key) {
      let file: IDBRequest<PictureFile | undefined> | undefined;
      let settings: IDBRequest<PictureSettings | undefined> | undefined;
      await run('readonly', (files, store) => { file = files.get(key); settings = store.get(key); });
      return file?.result ? { file: file.result, settings: settings?.result } : undefined;
    },
    write: (key, change) => run('readwrite', (files, settings) => {
      if (change.file) files.put(change.file, key);
      if (change.settings) settings.put(change.settings, key);
    }),
    remove: key => run('readwrite', (files, settings) => { files.delete(key); settings.delete(key); }),
  };
}

/**
 * The pictures of this session, written through to the backend. When storage is blocked or full the picture still works, kept in
 * memory only, and `persisted` says so.
 */
export class BackgroundStore {
  private readonly cache = new Map<string, BackgroundPicture | null>();
  persisted = true;

  constructor(private readonly backend: PictureBackend | null) {}

  async load(key: string): Promise<BackgroundPicture | null> {
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    let found: BackgroundPicture | null = null;
    try {
      const record = await this.backend?.read(key);
      if (record) found = { file: record.file, settings: record.settings ?? defaultPictureSettings() };
    } catch { this.persisted = false; }
    // A picture picked while the read was running wins.
    const current = this.cache.get(key);
    if (current !== undefined) return current;
    this.cache.set(key, found);
    return found;
  }

  async add(key: string, file: PictureFile): Promise<BackgroundPicture> {
    const picture = { file, settings: defaultPictureSettings() };
    this.cache.set(key, picture);
    await this.save(key, picture);
    return picture;
  }

  /** Change the settings in memory at once; `flush` writes them (callers debounce it while a slider or a drag moves). */
  update(key: string, settings: PictureSettings): BackgroundPicture | null {
    const picture = this.cache.get(key);
    if (!picture) return null;
    const next = { file: picture.file, settings };
    this.cache.set(key, next);
    return next;
  }

  async flush(key: string): Promise<void> {
    const picture = this.cache.get(key);
    if (picture) await this.write(() => this.backend?.write(key, { settings: picture.settings }));
  }

  async remove(key: string): Promise<void> {
    this.cache.set(key, null);
    await this.write(() => this.backend?.remove(key));
  }

  private save(key: string, picture: BackgroundPicture): Promise<void> {
    return this.write(() => this.backend?.write(key, picture));
  }

  private async write(action: () => Promise<void> | undefined): Promise<void> {
    if (!this.backend) { this.persisted = false; return; }
    try { await action(); } catch { this.persisted = false; }
  }
}
