import { MAX_BITMAP_FILE_BYTES, checkBitmapSize, readBitmapSize, runTraceJob, resolveTraceJob, sniffBitmapType,
  type BitmapType, type PaletteEntry, type RgbaImage, type TraceFailureCode, type TraceJobOptions, type TraceJobPath } from '@iconforge/trace';

/** Request: `bytes` only when the worker does not hold this `key` yet (a fresh worker after a cancel). */
export interface TraceRequest { id: number; key: string; bytes?: ArrayBuffer; options: Partial<TraceJobOptions> }
export interface TraceSourceInfo { mimeType: BitmapType; byteSize: number; sha256: string; width: number; height: number }
export type TraceReply =
  | { ok: true; id: number; source: TraceSourceInfo; svg: string; paths: TraceJobPath[]; palette: string[]; swatches: PaletteEntry[]; viewBox: number;
      nodeCount: number; pathCount: number; svgBytes: number; upscale: number; tracerVersion: string; options: TraceJobOptions; traceMs: number }
  | { ok: false; id: number; error: TraceFailureCode };

/** Decode and trace in a module worker (never on the main thread). One image is held between requests so option changes skip decoding. */
let held: { key: string; image: RgbaImage; source: TraceSourceInfo } | null = null;

class Failure extends Error { constructor(readonly code: TraceFailureCode) { super(code); } }

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function decode(buffer: ArrayBuffer): Promise<{ image: RgbaImage; source: TraceSourceInfo }> {
  const bytes = new Uint8Array(buffer);
  if (bytes.length > MAX_BITMAP_FILE_BYTES) throw new Failure('trace.file-too-large');
  const type = sniffBitmapType(bytes);
  if (!type) throw new Failure('trace.type-unsupported');
  // The header is read first so a decompression bomb is refused before any decoder allocates for it.
  const declared = readBitmapSize(bytes, type);
  const early = declared ? checkBitmapSize(declared.width, declared.height) : null;
  if (early) throw new Failure(early);
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') throw new Failure('trace.worker-failed');
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(new Blob([bytes], { type })); }
  catch { throw new Failure('trace.decode-failed'); }
  try {
    const tooLarge = checkBitmapSize(bitmap.width, bitmap.height);
    if (tooLarge) throw new Failure(tooLarge);
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Failure('trace.worker-failed');
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height);
    return { image: { width: bitmap.width, height: bitmap.height, data: pixels.data },
      source: { mimeType: type, byteSize: bytes.length, sha256: await sha256(bytes), width: bitmap.width, height: bitmap.height } };
  } finally { bitmap.close(); }
}

self.addEventListener('message', (event: MessageEvent<TraceRequest>) => {
  void (async (): Promise<void> => {
    const request = event.data;
    let reply: TraceReply;
    try {
      if (!request || typeof request.id !== 'number' || typeof request.key !== 'string') throw new Failure('trace.worker-failed');
      if (!held || held.key !== request.key) {
        if (!(request.bytes instanceof ArrayBuffer)) throw new Failure('trace.worker-failed');
        held = { key: request.key, ...(await decode(request.bytes)) };
      }
      const options = resolveTraceJob(request.options);
      const started = performance.now();
      const job = runTraceJob(held.image, options);
      const traceMs = performance.now() - started;
      if (job.stats.pathCount === 0) throw new Failure('trace.empty-result');
      reply = { ok: true, id: request.id, source: held.source, svg: job.svg, paths: [...job.paths], palette: [...job.palette], swatches: [...job.swatches],
        viewBox: options.gridSize, nodeCount: job.stats.nodeCount, pathCount: job.stats.pathCount, svgBytes: job.svgBytes,
        upscale: job.result.upscale, tracerVersion: job.tracerVersion, options, traceMs };
    } catch (error) {
      reply = { ok: false, id: request?.id ?? -1, error: error instanceof Failure ? error.code : 'trace.worker-failed' };
    }
    self.postMessage(reply);
  })();
});
