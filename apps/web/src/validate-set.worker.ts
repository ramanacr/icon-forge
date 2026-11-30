import type { ProjectV1 } from '@iconforge/project-model';
import { iconConsistencyWarnings, type IconConsistencyWarning } from './consistency.js';

export type ValidateSetReply =
  | { ok: true; revision: number; results: { iconId: string; warnings: IconConsistencyWarning[] }[]; computeMs: number }
  | { ok: false; error: string };

/** Set-wide `rule.validate` off the main thread (BB: Validate 500 icons ≤ 2 s in a worker). Read-only. */
self.addEventListener('message', (event: MessageEvent<{ project: ProjectV1 }>) => {
  const start = performance.now();
  let reply: ValidateSetReply;
  try {
    const project = event.data?.project;
    if (!project || !Array.isArray(project.icons)) throw new TypeError('validate.set.invalid');
    const results = project.icons.map(icon => ({ iconId: icon.id, warnings: iconConsistencyWarnings(project, icon) }));
    reply = { ok: true, revision: project.revision, results, computeMs: performance.now() - start };
  } catch (error) {
    reply = { ok: false, error: error instanceof Error ? error.message : 'validate.set.failed' };
  }
  self.postMessage(reply);
});
