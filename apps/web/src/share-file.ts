/**
 * The Web Share API for one exported file (ADR-037). No markup and no URL, so the strict CSP and Trusted Types policy are unaffected.
 * `download` tells the caller to use the ordinary download instead.
 */
export type ShareOutcome = 'shared' | 'cancelled' | 'download';

export interface SharePort {
  canShare?(data: { files: File[] }): boolean;
  share?(data: { files: File[] }): Promise<void>;
}

export const exportFile = (filename: string, bytes: Uint8Array): File => new File([new Uint8Array(bytes)], filename, { type: 'application/zip' });

export function canShareFile(port: SharePort, file: File): boolean {
  if (typeof port.share !== 'function' || typeof port.canShare !== 'function') return false;
  try { return port.canShare({ files: [file] }); } catch { return false; }
}

/**
 * Call straight from the click: browsers only share during the user's activation. A cancelled sheet is not a failure; anything else
 * (a file type the browser refuses, a lost activation) falls back to downloading.
 */
export async function shareFile(port: SharePort, file: File): Promise<ShareOutcome> {
  if (!canShareFile(port, file)) return 'download';
  try {
    await port.share!({ files: [file] });
    return 'shared';
  } catch (error) {
    return error instanceof Error && error.name === 'AbortError' ? 'cancelled' : 'download';
  }
}
