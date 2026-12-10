import { Worker } from '@iconforge/trusted-worker';
import type { TraceJobOptions } from '@iconforge/trace';
import type { TraceReply, TraceRequest } from './trace-image.worker.js';

export type TraceSuccess = Extract<TraceReply, { ok: true }>;

/** Longest a single trace may run before the worker is stopped (a 4096 x 4096 image is the cap, see `MAX_BITMAP_PIXELS`). */
export const TRACE_TIMEOUT_MS = 120_000;

/**
 * One picked image and its trace worker. `trace()` supersedes the call before it: a trace still running is cancelled by terminating
 * the worker (the algorithm is a synchronous loop, so that is the only way to stop it) and the next call starts a fresh one, which
 * decodes the held bytes again. `dispose()` cancels and releases everything, so a closed dialog leaves no work behind.
 */
export class TraceSession {
  private worker: globalThis.Worker | null = null;
  private workerKey: string | null = null;
  private pending: { id: number; resolve: (reply: TraceSuccess) => void; reject: (error: TypeError) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private sequence = 0;
  private disposed = false;

  constructor(private readonly bytes: ArrayBuffer, private readonly key: string) {}

  trace(options: Partial<TraceJobOptions>): Promise<TraceSuccess> {
    if (this.disposed) return Promise.reject(new TypeError('trace.cancelled'));
    this.cancel();
    return new Promise<TraceSuccess>((resolve, reject) => {
      const id = ++this.sequence;
      let worker: globalThis.Worker;
      try { worker = this.ensureWorker(); }
      catch { reject(new TypeError('trace.worker-failed')); return; }
      const timer = setTimeout(() => { this.cancel(); reject(new TypeError('trace.timeout')); }, TRACE_TIMEOUT_MS);
      this.pending = { id, resolve, reject, timer };
      const request: TraceRequest = { id, key: this.key, options };
      const first = this.workerKey !== this.key;
      if (first) request.bytes = this.bytes.slice(0);
      try { worker.postMessage(request); this.workerKey = this.key; }
      catch { this.settle(() => reject(new TypeError('trace.worker-failed'))); }
    });
  }

  private ensureWorker(): globalThis.Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./trace-image.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<TraceReply>) => {
      const reply = event.data;
      const current = this.pending;
      if (!current || reply?.id !== current.id) return;
      this.settle(() => reply.ok ? current.resolve(reply) : current.reject(new TypeError(reply.error)));
    };
    worker.onerror = () => { const current = this.pending; this.drop(); this.settle(() => current?.reject(new TypeError('trace.worker-failed'))); };
    worker.onmessageerror = () => { const current = this.pending; this.drop(); this.settle(() => current?.reject(new TypeError('trace.worker-failed'))); };
    this.worker = worker;
    this.workerKey = null;
    return worker;
  }

  private settle(action: () => void): void {
    const current = this.pending;
    if (current) { clearTimeout(current.timer); this.pending = null; }
    action();
  }

  private drop(): void { this.worker?.terminate(); this.worker = null; this.workerKey = null; }

  /** Stop the running trace, if any. Its promise rejects with `trace.cancelled`. */
  cancel(): void {
    const current = this.pending;
    if (!current) return;
    clearTimeout(current.timer);
    this.pending = null;
    this.drop();
    current.reject(new TypeError('trace.cancelled'));
  }

  dispose(): void { this.cancel(); this.drop(); this.disposed = true; }
}
