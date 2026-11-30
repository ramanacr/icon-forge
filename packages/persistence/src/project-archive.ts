import { unzipSync, zipSync, type Zippable } from 'fflate';
import { assertProject, canonicalJson, openProjectDocument, type MigrationStep, type ProjectV1 } from '@iconforge/project-model';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
// Local-time constructor on purpose: fflate encodes DOS time from local getters, so this is 1980-01-01 00:00 in every TZ.
const ZIP_EPOCH = new Date(1980, 0, 1);
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 10_000;
const MAX_RATIO = 100;
/** The 100:1 ratio limit applies above this size; below it ZIP framing overhead dominates and totals are already bounded. */
const RATIO_MIN_BYTES = 4096;
const NESTED_ARCHIVE_EXTENSION = /\.(?:zip|iconproj|jar|apk|docx|xlsx|pptx|odt|gz|tgz|tar|7z|rar|bz2|xz|zst)$/i;

export interface ProjectArchive {
  project: ProjectV1;
  attachments: Record<string, Uint8Array>;
}
export type ProjectArchiveOpen =
  | { mode: 'read-write'; project: ProjectV1; migratedFrom: string | null; attachments: Record<string, Uint8Array> }
  | { mode: 'read-only'; reason: 'future-major' | 'unsupported-version'; original: unknown; attachments: Record<string, Uint8Array> };

async function hexSha256(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function assertAttachmentPath(path: string): void {
  const valid = /^originals\/[0-9a-f]{64}\.svg$/.test(path)
    || /^extensions\/[A-Za-z0-9_-]+\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(path);
  if (!valid || path.split('/').some(part => part === '..' || part === '.')) throw new TypeError('project-archive.path');
}

async function assertOriginalHash(path: string, bytes: Uint8Array): Promise<void> {
  if (path.startsWith('originals/') && path.slice(10, -4) !== await hexSha256(bytes)) {
    throw new TypeError('project-archive.original-hash-mismatch');
  }
}

export async function encodeProjectArchive(
  project: ProjectV1,
  attachments: Record<string, Uint8Array> = {},
): Promise<Uint8Array> {
  assertProject(project);
  const projectBytes = encoder.encode(canonicalJson(project));
  if (projectBytes.length > MAX_ENTRY_BYTES || Object.keys(attachments).length + 2 > MAX_ENTRIES) {
    throw new TypeError('project-archive.size-limit');
  }
  const manifest = {
    format: 'iconforge-project', formatVersion: 1, schemaVersion: project.schemaVersion,
    projectId: project.id, contentSha256: await hexSha256(projectBytes),
  };
  const manifestBytes = encoder.encode(canonicalJson(manifest));
  const files: Zippable = {
    'manifest.json': manifestBytes,
    'project.json': projectBytes,
  };
  let totalSize = projectBytes.length + manifestBytes.length;
  for (const path of Object.keys(attachments).sort()) {
    assertAttachmentPath(path);
    if (attachments[path]!.length > MAX_ENTRY_BYTES) throw new TypeError('project-archive.size-limit');
    totalSize += attachments[path]!.length;
    if (totalSize > MAX_ARCHIVE_BYTES) throw new TypeError('project-archive.size-limit');
    await assertOriginalHash(path, attachments[path]!);
    files[path] = attachments[path]!;
  }
  const archive = zipSync(files, { mtime: ZIP_EPOCH, level: 9 });
  if (archive.length > MAX_ARCHIVE_BYTES) throw new TypeError('project-archive.size-limit');
  return archive;
}

function startsWithArchiveMagic(data: Uint8Array): boolean {
  const [a, b, c, d] = data;
  return (a === 0x50 && b === 0x4b && (c === 3 || c === 5 || c === 7) && (d === 4 || d === 6 || d === 8))
    || (a === 0x1f && b === 0x8b) || (a === 0x37 && b === 0x7a && c === 0xbc && d === 0xaf)
    || (a === 0x52 && b === 0x61 && c === 0x72 && d === 0x21) || (a === 0x42 && b === 0x5a && c === 0x68)
    || (a === 0xfd && b === 0x37 && c === 0x7a && d === 0x58) || (a === 0x28 && b === 0xb5 && c === 0x2f && d === 0xfd);
}

/**
 * Validates the central directory from raw bytes before any entry is decompressed. This covers properties
 * fflate's filter callback cannot see: symlinks, encryption, ZIP64, backslash and drive-letter names,
 * case-colliding names, compression ratio and malformed directory structure.
 */
export function assertSafeArchiveStructure(bytes: Uint8Array): void {
  if (bytes.length < 22) throw new TypeError('project-archive.corrupt');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (view.getUint32(at, true) === 0x06054b50) { eocd = at; break; }
  }
  if (eocd < 0) throw new TypeError('project-archive.corrupt');
  const count = view.getUint16(eocd + 10, true);
  const directorySize = view.getUint32(eocd + 12, true);
  const directoryOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    throw new TypeError('project-archive.zip64');
  }
  if (count > MAX_ENTRIES) throw new TypeError('project-archive.size-limit');
  if (directoryOffset + directorySize > eocd) throw new TypeError('project-archive.corrupt');
  const exact = new Set<string>();
  const folded = new Set<string>();
  let total = 0;
  let at = directoryOffset;
  for (let index = 0; index < count; index++) {
    if (at + 46 > eocd || view.getUint32(at, true) !== 0x02014b50) throw new TypeError('project-archive.corrupt');
    const madeBy = view.getUint16(at + 4, true);
    const flags = view.getUint16(at + 8, true);
    const compressed = view.getUint32(at + 20, true);
    const original = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const next = at + 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    const externalAttributes = view.getUint32(at + 38, true);
    if (next > eocd) throw new TypeError('project-archive.corrupt');
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    if ((flags & 0x2041) !== 0) throw new TypeError('project-archive.encrypted');
    if (compressed === 0xffffffff || original === 0xffffffff) throw new TypeError('project-archive.zip64');
    // Unix host (3): the high 16 bits are st_mode. Only regular files are accepted.
    if ((madeBy >> 8) === 3) {
      const type = (externalAttributes >>> 16) & 0o170000;
      if (type === 0o120000) throw new TypeError('project-archive.symlink');
      if (type !== 0 && type !== 0o100000) throw new TypeError('project-archive.special-file');
    }
    if (name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\0')
      || name.split('/').some(part => part === '..' || part === '.' || part === '')) {
      throw new TypeError('project-archive.path');
    }
    if (exact.has(name)) throw new TypeError('project-archive.duplicate-entry');
    exact.add(name);
    const key = name.normalize('NFC').toLowerCase();
    if (folded.has(key)) throw new TypeError('project-archive.case-collision');
    folded.add(key);
    if (NESTED_ARCHIVE_EXTENSION.test(name)) throw new TypeError('project-archive.nested-archive');
    if (original > MAX_ENTRY_BYTES) throw new TypeError('project-archive.size-limit');
    total += original;
    if (total > MAX_ARCHIVE_BYTES) throw new TypeError('project-archive.size-limit');
    if (original > RATIO_MIN_BYTES && original > MAX_RATIO * Math.max(compressed, 1)) {
      throw new TypeError('project-archive.ratio');
    }
    at = next;
  }
}

function parseArchiveJson(bytes: Uint8Array): unknown {
  try { return JSON.parse(decoder.decode(bytes)); }
  catch { throw new TypeError('project-archive.corrupt'); }
}

export async function openProjectArchive(bytes: Uint8Array, migrations: readonly MigrationStep[] = []): Promise<ProjectArchiveOpen> {
  if (bytes.length > MAX_ARCHIVE_BYTES) throw new TypeError('project-archive.size-limit');
  assertSafeArchiveStructure(bytes);
  const names = new Set<string>();
  let totalSize = 0;
  let files: Record<string, Uint8Array>;
  try { files = unzipSync(bytes, { filter: info => {
    if (info.name !== 'manifest.json' && info.name !== 'project.json') assertAttachmentPath(info.name);
    if (names.has(info.name)) throw new TypeError('project-archive.duplicate-entry');
    names.add(info.name);
    totalSize += info.originalSize;
    if (names.size > MAX_ENTRIES || !Number.isSafeInteger(info.originalSize)
      || info.originalSize > MAX_ENTRY_BYTES || totalSize > MAX_ARCHIVE_BYTES) {
      throw new TypeError('project-archive.size-limit');
    }
    return true;
  } }); }
  // fflate reports truncated or damaged deflate data with raw messages ("unexpected EOF"); callers get one stable code.
  catch (error) { throw error instanceof TypeError && error.message.startsWith('project-archive.') ? error : new TypeError('project-archive.corrupt'); }
  if (!files['manifest.json'] || !files['project.json']) throw new TypeError('project-archive.missing-entry');
  for (const path of Object.keys(files)) {
    if (path !== 'manifest.json' && path !== 'project.json') assertAttachmentPath(path);
  }
  const projectBytes = files['project.json'];
  const manifest: unknown = parseArchiveJson(files['manifest.json']);
  if (typeof manifest !== 'object' || manifest === null || !('format' in manifest)
    || manifest.format !== 'iconforge-project' || !('formatVersion' in manifest) || manifest.formatVersion !== 1
    || !('contentSha256' in manifest) || manifest.contentSha256 !== await hexSha256(projectBytes)) {
    throw new TypeError('project-archive.hash-mismatch');
  }
  const document: unknown = parseArchiveJson(projectBytes);
  if (typeof document !== 'object' || document === null || !('id' in document) || !('schemaVersion' in document)
    || !('projectId' in manifest) || manifest.projectId !== document.id
    || !('schemaVersion' in manifest) || manifest.schemaVersion !== document.schemaVersion
    || decoder.decode(projectBytes) !== canonicalJson(document)) throw new TypeError('project-archive.invalid-manifest');
  const attachments: Record<string, Uint8Array> = {};
  for (const [path, data] of Object.entries(files)) {
    if (path !== 'manifest.json' && path !== 'project.json') {
      if (startsWithArchiveMagic(data)) throw new TypeError('project-archive.nested-archive');
      await assertOriginalHash(path, data);
      attachments[path] = data;
    }
  }
  return { ...openProjectDocument(document, migrations), attachments };
}

export async function decodeProjectArchive(bytes: Uint8Array): Promise<ProjectArchive> {
  const opened = await openProjectArchive(bytes);
  if (opened.mode === 'read-only') throw new TypeError('project-archive.read-only');
  return { project: opened.project, attachments: opened.attachments };
}
