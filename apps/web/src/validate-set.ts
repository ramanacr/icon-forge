import type { ProjectV1 } from '@iconforge/project-model';
import type { IconConsistencyWarning } from './consistency.js';
import type { ValidateSetReply } from './validate-set.worker.js';
import { Worker } from '@iconforge/trusted-worker';

export interface SetValidation { revision: number; warnings: Map<string, IconConsistencyWarning[]>; computeMs: number }

/** One short-lived worker per validation; the project is copied in and nothing is written back. */
export function validateSetInWorker(project: ProjectV1): Promise<SetValidation> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./validate-set.worker.js', import.meta.url), { type: 'module' });
    let settled = false;
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.terminate();
      action();
    };
    const timer = setTimeout(() => finish(() => reject(new TypeError('validate.set.timeout'))), 10_000);
    worker.onmessage = (event: MessageEvent<ValidateSetReply>) => {
      const reply = event.data;
      finish(() => reply?.ok
        ? resolve({ revision: reply.revision, computeMs: reply.computeMs,
          warnings: new Map(reply.results.filter(item => item.warnings.length).map(item => [item.iconId, item.warnings])) })
        : reject(new TypeError(reply?.error ?? 'validate.set.worker-error')));
    };
    worker.onerror = () => finish(() => reject(new TypeError('validate.set.worker-error')));
    worker.onmessageerror = () => finish(() => reject(new TypeError('validate.set.worker-message-error')));
    try { worker.postMessage({ project }); } catch (error) { finish(() => reject(error)); }
  });
}
