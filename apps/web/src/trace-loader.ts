/**
 * Loads the Trace image dialog (ADR-030) on first use. Builds without the tracer (types/build-flags.d.ts) replace this file with
 * `trace-loader.none.ts` (angular.json, configuration `no-tracer`), so nothing in their program refers to the dialog.
 */
export const loadTraceDialog = () => import('./trace-dialog.js');
