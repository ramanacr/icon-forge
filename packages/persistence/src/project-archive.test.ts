import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { unzipSync, zipSync } from 'fflate';
import { ProjectDispatcher } from '@iconforge/application';
import { canonicalJson } from '@iconforge/project-model';
import { assertSafeArchiveStructure, decodeProjectArchive, encodeProjectArchive, openProjectArchive } from './project-archive.js';

const id = '0198e09b-a810-7000-8000-000000000001';
const dispatcher = new ProjectDispatcher();
dispatcher.dispatch({ commandVersion: '1.0', projectId: id, commandId: '0198e09b-a810-7000-8000-000000000002',
  issuedAt: '2026-10-02T00:00:00Z', actor: { kind: 'user' }, type: 'project.create', payload: { id, name: 'Medical' } });
const project = dispatcher.project!;
const ARCHIVE_GOLDEN_SHA256 = '90240fc56d073449342e0f0968dd7ad812aca8b2dda0aac36689cf1076a77a4c';

describe('.iconproj ZIP', () => {
  it('encodes deterministic bytes and validates the project hash on read', async () => {
    const first = await encodeProjectArchive(project);
    const second = await encodeProjectArchive(project);
    expect(first).toEqual(second);
    const entries = unzipSync(first);
    expect(Object.keys(entries).sort()).toEqual(['manifest.json', 'project.json']);
    expect(new TextDecoder().decode(entries['project.json'])).toBe(canonicalJson(project));
    const opened = await decodeProjectArchive(first);
    expect(opened.project).toEqual(project);
  });

  it('rejects a modified project even when the ZIP itself is valid', async () => {
    const entries = unzipSync(await encodeProjectArchive(project));
    entries['project.json'] = new TextEncoder().encode(canonicalJson({ ...project, name: 'Tampered' }));
    await expect(decodeProjectArchive(zipSync(entries))).rejects.toThrow('project-archive.hash-mismatch');
  });

  it('preserves originals and extension payloads', async () => {
    const original = new TextEncoder().encode('<svg/>');
    const hash = createHash('sha256').update(original).digest('hex');
    const bytes = await encodeProjectArchive(project, {
      [`originals/${hash}.svg`]: original,
      'extensions/vendor/data.bin': new Uint8Array([0, 1, 255]),
    });
    const opened = await decodeProjectArchive(bytes);
    expect(opened.attachments['extensions/vendor/data.bin']).toEqual(new Uint8Array([0, 1, 255]));
  });

  it('rejects arbitrary extra ZIP paths', async () => {
    await expect(encodeProjectArchive(project, { '../escape': new Uint8Array() })).rejects.toThrow('project-archive.path');
  });

  it('rejects an original whose path does not match its content', async () => {
    await expect(encodeProjectArchive(project, {
      'originals/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.svg': new TextEncoder().encode('<svg/>'),
    })).rejects.toThrow('project-archive.original-hash-mismatch');
  });

  it('rejects zip-slip paths and oversized decompression before extracting', async () => {
    const normal = unzipSync(await encodeProjectArchive(project));
    await expect(decodeProjectArchive(zipSync({ ...normal, '../escape.svg': new Uint8Array([1]) })))
      .rejects.toThrow('project-archive.path');
    const bomb = zipSync({ ...normal, 'extensions/vendor/large.bin': new Uint8Array(17 * 1024 * 1024) });
    expect(bomb.length).toBeLessThan(100_000);
    await expect(decodeProjectArchive(bomb)).rejects.toThrow('project-archive.size-limit');
  });

  it('opens a future major project read-only with its original data intact', async () => {
    const entries = unzipSync(await encodeProjectArchive(project));
    const future = { ...project, schemaVersion: '2.0', futureField: { value: 7 } };
    entries['project.json'] = new TextEncoder().encode(canonicalJson(future));
    const manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json']));
    manifest.schemaVersion = '2.0';
    manifest.contentSha256 = createHash('sha256').update(entries['project.json']!).digest('hex');
    entries['manifest.json'] = new TextEncoder().encode(canonicalJson(manifest));
    const archive = zipSync(entries);
    const opened = await openProjectArchive(archive);
    expect(opened).toMatchObject({ mode: 'read-only', reason: 'future-major', original: future });
    await expect(decodeProjectArchive(archive)).rejects.toThrow('project-archive.read-only');
  });

  describe('hostile archive corpus (S-09) is rejected before decompression', () => {
    const base = async () => unzipSync(await encodeProjectArchive(project));
    const reject = async (entries: Record<string, any>, code: string, structural = true) => {
      const archive = zipSync({ ...(await base()), ...entries });
      await expect(decodeProjectArchive(archive)).rejects.toThrow(code);
      if (structural) expect(() => assertSafeArchiveStructure(archive)).toThrow(code);
    };
    const one = new Uint8Array([1]);
    it.each([
      ['parent traversal', '../escape.svg', 'project-archive.path'],
      ['nested traversal', 'extensions/a/../../../x', 'project-archive.path'],
      ['absolute path', '/etc/passwd', 'project-archive.path'],
      ['backslash separators', 'extensions\\a\\x', 'project-archive.path'],
      ['drive letter', 'C:/x', 'project-archive.path'],
      ['empty segment', 'extensions//a/x', 'project-archive.path'],
      ['directory entry', 'extensions/', 'project-archive.path'],
      ['NUL byte', 'extensions/a/x\0.svg', 'project-archive.path'],
    ])('rejects %s', async (_label, name, code) => reject({ [name]: one }, code));

    it('rejects case-colliding names', async () => {
      await reject({ 'extensions/v/Icon.txt': one, 'extensions/v/icon.txt': one }, 'project-archive.case-collision');
      await reject({ 'Project.json': one }, 'project-archive.case-collision');
    });
    it('rejects nested archives by extension and by content', async () => {
      await reject({ 'extensions/v/inner.zip': one }, 'project-archive.nested-archive');
      const inner = zipSync({ 'a.txt': one });
      await reject({ 'extensions/v/payload.bin': inner }, 'project-archive.nested-archive', false);
      await reject({ 'extensions/v/payload.bin': new Uint8Array([0x1f, 0x8b, 8, 0]) }, 'project-archive.nested-archive', false);
    });
    it('rejects symlink and special-file entries from the central directory', async () => {
      await reject({ 'extensions/v/link': [one, { os: 3, attrs: (0o120777 << 16) >>> 0 }] }, 'project-archive.symlink');
      await reject({ 'extensions/v/dev': [one, { os: 3, attrs: (0o020666 << 16) >>> 0 }] }, 'project-archive.special-file');
      const regular = zipSync({ ...(await base()), 'extensions/v/ok': [one, { os: 3, attrs: (0o100644 << 16) >>> 0 }] });
      await expect(decodeProjectArchive(regular)).resolves.toBeDefined();
    });
    it('rejects compression-ratio bombs inside the per-entry limit, and entries over the limits', async () => {
      const bomb = zipSync({ ...(await base()), 'extensions/v/zeros.bin': new Uint8Array(10 * 1024 * 1024) });
      expect(bomb.length).toBeLessThan(20_000);
      await expect(decodeProjectArchive(bomb)).rejects.toThrow('project-archive.ratio');
      await expect(decodeProjectArchive(zipSync({ ...(await base()), 'extensions/v/z.bin': new Uint8Array(17 * 1024 * 1024) })))
        .rejects.toThrow('project-archive.size-limit');
      const many: Record<string, Uint8Array> = {};
      for (let i = 0; i < 10_001; i++) many[`extensions/v/${i}`] = one;
      await expect(decodeProjectArchive(zipSync({ ...(await base()), ...many }, { level: 0 }))).rejects.toThrow('project-archive.size-limit');
    });
    it('rejects encrypted-flag, truncated and garbage archives', async () => {
      const valid = await encodeProjectArchive(project);
      const flagged = valid.slice();
      const view = new DataView(flagged.buffer);
      let at = flagged.length - 22;
      while (view.getUint32(at, true) !== 0x06054b50) at--;
      view.setUint16(view.getUint32(at + 16, true) + 8, 1, true);
      await expect(decodeProjectArchive(flagged)).rejects.toThrow('project-archive.encrypted');
      await expect(decodeProjectArchive(valid.slice(0, valid.length - 30))).rejects.toThrow();
      await expect(decodeProjectArchive(new Uint8Array(64).fill(7))).rejects.toThrow('project-archive.corrupt');
      await expect(decodeProjectArchive(new Uint8Array(0))).rejects.toThrow('project-archive.corrupt');
    });
    it('does not trust a central directory that understates the size of an entry', async () => {
      const entries = await base();
      const archive = zipSync({ ...entries, 'extensions/v/big.bin': new Uint8Array(100_000).map((_, i) => (i * 2654435761) >>> 24) });
      const view = new DataView(archive.buffer);
      let at = archive.length - 22;
      while (view.getUint32(at, true) !== 0x06054b50) at--;
      let cd = view.getUint32(at + 16, true);
      for (let i = 0; i < view.getUint16(at + 10, true); i++) {
        const name = new TextDecoder().decode(archive.subarray(cd + 46, cd + 46 + view.getUint16(cd + 28, true)));
        if (name === 'extensions/v/big.bin') view.setUint32(cd + 24, 10, true);
        cd += 46 + view.getUint16(cd + 28, true) + view.getUint16(cd + 30, true) + view.getUint16(cd + 32, true);
      }
      const opened = await decodeProjectArchive(archive);
      expect(opened.attachments['extensions/v/big.bin']!.length).toBeLessThanOrEqual(10);
    });
  });

  it('has pinned deterministic archive bytes for a fixed project with attachments', async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const hash = createHash('sha256').update(svg).digest('hex');
    const bytes = await encodeProjectArchive(project, { [`originals/${hash}.svg`]: svg, 'extensions/vendor/a.json': new Uint8Array([123, 125]) });
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(ARCHIVE_GOLDEN_SHA256);
    expect(await encodeProjectArchive(project, { 'extensions/vendor/a.json': new Uint8Array([123, 125]), [`originals/${hash}.svg`]: svg })).toEqual(bytes);
  });
});
