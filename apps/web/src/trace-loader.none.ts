import type { Type } from '@angular/core';
import type { TracedFromV1 } from '@iconforge/project-model';

/** The part of the dialog that the app uses (`TraceDialog.open` and `TraceHost` in trace-dialog.ts), restated so nothing here imports it. */
interface TraceDialogStandIn {
  open(host: { gridSize(): number; canEdit(): boolean; addTracedIcon(svg: Uint8Array, fileName: string, tracedFrom: TracedFromV1): Promise<string | null> },
    origin?: Event | HTMLElement | null, file?: File): void;
}

/**
 * Stands in for `trace-loader.ts` in builds without the tracer (types/build-flags.d.ts, angular.json configuration `no-tracer`).
 * It refers to nothing of the tracer, so with `tsconfig.no-tracer.json` the dialog, its worker and the tracer are not bundled.
 * (The Draw screen's background picture does use the file limits of `@iconforge/trace`; tree shaking keeps the tracer itself out, and
 * `scripts/check-tracer-excluded.mjs` proves it.) The app never calls it there: Trace image is hidden and its code sits behind `__ICONFORGE_TRACER__`.
 */
export function loadTraceDialog(): Promise<{ TraceDialog: Type<TraceDialogStandIn> }> {
  return Promise.reject(new Error('The image tracer is not in this build of IconForge'));
}
