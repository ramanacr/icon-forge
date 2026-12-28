import { describe, expect, it } from 'vitest';
import { compileSvgProfile } from '@iconforge/compiler-core';
import { defaultDesignSystem } from '@iconforge/commands';
import { encodeProjectArchive } from '@iconforge/persistence';
import type { ProjectV1 } from '@iconforge/project-model';
import { MAX_BITMAP_FILE_BYTES } from '@iconforge/trace';
import { BackgroundStore, DEFAULT_BACKGROUND_OPACITY, checkPictureBytes, clampSettings, defaultPictureSettings, pictureKey, pictureRect,
  type PictureBackend, type PictureFile, type PictureSettings } from './draw-background.js';

/** A PNG signature and IHDR claiming a size; the header check reads nothing else. */
const pngHeader = (width: number, height: number): Uint8Array => {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 0, 0, 0, 0, 0]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width); view.setUint32(20, height);
  return bytes;
};
const file: PictureFile = { name: 'photo.png', type: 'image/png', bytes: new Uint8Array([1, 2, 3]).buffer, width: 200, height: 100 };

function memory(fail = false): PictureBackend & { files: Map<string, PictureFile>; settings: Map<string, PictureSettings> } {
  const files = new Map<string, PictureFile>(); const settings = new Map<string, PictureSettings>();
  const guard = (): void => { if (fail) throw new Error('quota'); };
  return { files, settings,
    async read(key) { guard(); const found = files.get(key); return found ? { file: found, settings: settings.get(key) } : undefined; },
    async write(key, change) { guard(); if (change.file) files.set(key, change.file); if (change.settings) settings.set(key, change.settings); },
    async remove(key) { guard(); files.delete(key); settings.delete(key); } };
}

describe('background picture state', () => {
  it('starts at 30% opacity, fitted and centred, and scales and moves about the centre', () => {
    const settings = defaultPictureSettings();
    expect(settings).toEqual({ opacity: DEFAULT_BACKGROUND_OPACITY, scale: 1, x: 0, y: 0, visible: true });
    expect(DEFAULT_BACKGROUND_OPACITY).toBe(0.3);
    expect(pictureRect([0, 0, 24, 24], file, settings)).toEqual({ x: 0, y: 6, width: 24, height: 12 });
    expect(pictureRect([0, 0, 24, 24], file, { ...settings, scale: 0.5, x: 1, y: -2 })).toEqual({ x: 7, y: 7, width: 12, height: 6 });
    expect(clampSettings({ opacity: 7, scale: 0, x: 999, y: Number.NaN, visible: false }, [0, 0, 24, 24]))
      .toEqual({ opacity: 1, scale: 0.1, x: 24, y: 0, visible: false });
  });

  it('applies the Trace image limits before anything decodes the file', () => {
    expect(checkPictureBytes(pngHeader(64, 64))).toEqual({ type: 'image/png' });
    expect(checkPictureBytes(pngHeader(5000, 64))).toMatchObject({ error: expect.stringContaining('4096') });
    expect(checkPictureBytes(new Uint8Array(MAX_BITMAP_FILE_BYTES + 1))).toMatchObject({ error: expect.stringContaining('20 MB') });
    expect(checkPictureBytes(new TextEncoder().encode('<svg/>'))).toMatchObject({ error: expect.stringContaining('PNG, JPEG or WebP') });
  });

  it('keeps one picture per icon, writes settings apart from the bytes, and forgets on remove', async () => {
    const backend = memory();
    const store = new BackgroundStore(backend);
    const key = pictureKey('project', 'icon');
    expect(await store.load(key)).toBeNull();
    await store.add(key, file);
    store.update(key, { ...defaultPictureSettings(), opacity: 0.6 });
    expect(backend.settings.get(key)!.opacity).toBe(0.3);
    await store.flush(key);
    expect(backend.settings.get(key)!.opacity).toBe(0.6);
    // A later visit reads it back; another icon has none.
    const next = new BackgroundStore(backend);
    expect((await next.load(key))!.settings.opacity).toBe(0.6);
    expect(await next.load(pictureKey('project', 'other'))).toBeNull();
    await next.remove(key);
    expect(backend.files.size + backend.settings.size).toBe(0);
    expect(await next.load(key)).toBeNull();
  });

  it('still shows a picture, and says so, when the browser cannot store it', async () => {
    for (const backend of [memory(true), null]) {
      const store = new BackgroundStore(backend);
      await store.load('p/i');
      await store.add('p/i', file);
      expect(store.persisted).toBe(false);
      expect((await store.load('p/i'))!.file.name).toBe('photo.png');
    }
  });

  it('is not part of the project: exports and the project file cannot contain it', async () => {
    const project: ProjectV1 = { schemaVersion: '1.1', id: '0198e09b-a810-7000-8000-000000000001', name: 'p', revision: 1,
      designSystem: defaultDesignSystem(24), tokens: [], components: [], provenance: [],
      exportProfiles: [{ id: '0198e09b-a810-7000-8000-000000000002', name: 'web-svg', target: 'svg',
        options: { precision: 3, sizeAttrs: true, paintMode: 'currentColor', metadata: false } }],
      icons: [{ id: '0198e09b-a810-7000-8000-000000000003', name: 'drawn', aliases: [], tags: [], viewBox: [0, 0, 24, 24],
        nodes: [], variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [] }] };
    const svgBefore = compileSvgProfile(project, 'web-svg').artifacts['drawn.svg'];
    const archiveBefore = await encodeProjectArchive(project);
    const store = new BackgroundStore(memory());
    await store.add(pictureKey(project.id, project.icons[0]!.id), file);
    expect(compileSvgProfile(project, 'web-svg').artifacts['drawn.svg']).toEqual(svgBefore);
    expect(await encodeProjectArchive(project)).toEqual(archiveBefore);
  });
});
