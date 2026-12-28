import { describe, expect, it, vi } from 'vitest';
import { canShareFile, exportFile, shareFile, type SharePort } from './share-file.js';

const file = exportFile('set-svg.zip', new Uint8Array([80, 75, 5, 6]));
const failing = (name: string): SharePort => ({ canShare: () => true, share: () => Promise.reject(new DOMException('no', name)) });

describe('sharing an exported file', () => {
  it('wraps the bytes as a named ZIP file', async () => {
    expect([file.name, file.type, file.size]).toEqual(['set-svg.zip', 'application/zip', 4]);
  });

  it('is offered only where the browser can share that file', () => {
    expect(canShareFile({}, file)).toBe(false);
    expect(canShareFile({ share: async () => {} }, file)).toBe(false);
    expect(canShareFile({ share: async () => {}, canShare: () => false }, file)).toBe(false);
    expect(canShareFile({ share: async () => {}, canShare: () => { throw new TypeError('x'); } }, file)).toBe(false);
    expect(canShareFile({ share: async () => {}, canShare: () => true }, file)).toBe(true);
  });

  it('passes the file to the share sheet', async () => {
    const share = vi.fn(async () => {});
    await expect(shareFile({ canShare: () => true, share }, file)).resolves.toBe('shared');
    expect(share).toHaveBeenCalledWith({ files: [file] });
  });

  it('keeps a cancelled sheet as cancelled and downloads after any other failure', async () => {
    await expect(shareFile(failing('AbortError'), file)).resolves.toBe('cancelled');
    await expect(shareFile(failing('NotAllowedError'), file)).resolves.toBe('download');
    await expect(shareFile(failing('DataError'), file)).resolves.toBe('download');
    await expect(shareFile({}, file)).resolves.toBe('download');
  });
});
