import type { FrameworkPackageOptions } from '@iconforge/compiler-core';
import type { ProjectV1 } from '@iconforge/project-model';
import { ExportCompileError, type CompiledExport } from './export-wizard.js';
import type { CompileReply, CompileRequest, FontBuildInfo } from './compiler.worker.js';
import { Worker } from '@iconforge/trusted-worker';

const COMPILE_TIMEOUT_MS = 60_000;
let worker: Worker | undefined;
let nextId = 1;
const pending = new Map<number, { resolve(reply: CompileReply): void; reject(error: Error): void }>();

function reset(error: Error): void {
  worker?.terminate();
  worker = undefined;
  for (const entry of pending.values()) entry.reject(error);
  pending.clear();
}

function ensureWorker(): Worker {
  if (worker) return worker;
  const created = new Worker(new URL('./compiler.worker.js', import.meta.url), { type: 'module' });
  created.onmessage = (event: MessageEvent<CompileReply>) => {
    const entry = pending.get(event.data.id);
    pending.delete(event.data.id);
    entry?.resolve(event.data);
  };
  created.onerror = () => reset(new TypeError('compile.worker-error'));
  created.onmessageerror = () => reset(new TypeError('compile.worker-message-error'));
  worker = created;
  return created;
}

/** Compile one profile of `project` in the shared compiler worker; rejects with `ExportCompileError`, never a partial result. */
export function compileInWorker(project: ProjectV1, profileName: string, framework?: FrameworkPackageOptions): Promise<CompiledExport & { font?: FontBuildInfo }> {
  const id = nextId++;
  const request: CompileRequest = { id, project, profileName, wasmUrl: new URL('assets/resvg/index_bg.wasm', document.baseURI).href,
    ...(framework ? { framework } : {}) };
  return new Promise<CompileReply>((resolve, reject) => {
    const timer = setTimeout(() => reset(new TypeError('compile.timeout')), COMPILE_TIMEOUT_MS);
    pending.set(id, { resolve: reply => { clearTimeout(timer); resolve(reply); }, reject: error => { clearTimeout(timer); reject(error); } });
    try { ensureWorker().postMessage(request); }
    catch (error) { clearTimeout(timer); pending.delete(id); reject(error instanceof Error ? error : new TypeError(String(error))); }
  }).then(reply => {
    if (!reply.ok) throw new ExportCompileError(reply.error, reply.paths, reply.details);
    return { artifacts: reply.artifacts, manifestBytes: reply.manifestBytes, archive: reply.archive, ...(reply.font ? { font: reply.font } : {}) };
  });
}
