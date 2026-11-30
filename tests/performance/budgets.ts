/**
 * BROWSER_AND_PERFORMANCE_BUDGETS.md, "Performance budgets": the spec values in one place. BB gates every row at its value
 * +10 % (`gate`), measured in Chromium only; Firefox and WebKit run the same scenarios as correctness smoke checks.
 * Every row has an automated check; the table below names it, and `tests/performance/coverage.test.ts` fails if a row loses one.
 */
export const BUDGET = {
  coldShellMs: 2_500,
  open100Ms: 1_000,
  transformFrameMs: 1_000 / 60,
  transformWorstFrameMs: 1_000 / 30,
  commandApplyUndoMs: 50,
  styleDryRun100Ms: 500,
  validate500Ms: 2_000,
  compile100Ms: 2_000,
  raster512Ms: 250,
  outlineMs: 15,
  font200Ms: 3_000,
  import2MbParseMs: 300,
  autosaveFlushMs: 30,
  memory500Bytes: 350 * 1024 * 1024,
  liveThumbnails: 300,
} as const;

export const TOLERANCE = 1.1;
/** The enforced limit for a budget row. */
export const gate = (budget: number): number => budget * TOLERANCE;

/** Budget row -> the test (title fragment) that enforces it; the coverage test greps for each fragment. */
export const CHECKS: Record<keyof typeof BUDGET, { file: string; title: string }> = {
  coldShellMs: { file: 'tests/performance/budgets.pw.ts', title: 'cold shell becomes interactive' },
  open100Ms: { file: 'tests/performance/phase0.pw.ts', title: 'Phase 0 validation, command history and SVG throughput budgets' },
  transformFrameMs: { file: 'tests/web/m1.pw.ts', title: '225-shape scene stable' },
  transformWorstFrameMs: { file: 'tests/web/m1.pw.ts', title: '225-shape scene stable' },
  commandApplyUndoMs: { file: 'tests/performance/phase0.pw.ts', title: 'Phase 0 validation, command history and SVG throughput budgets' },
  styleDryRun100Ms: { file: 'tests/performance/batch.pw.ts', title: 'Phase 4 100-icon batch dry-run' },
  validate500Ms: { file: 'tests/performance/batch.pw.ts', title: 'WU-17 validate 500 icons' },
  compile100Ms: { file: 'tests/performance/budgets.pw.ts', title: 'compiles 100 simple icons' },
  raster512Ms: { file: 'tests/raster/s04.pw.ts', title: 'S-04 rasterizes one 512x512 icon' },
  outlineMs: { file: 'tests/outline/s03.pw.ts', title: 'S-03 typical icon outlining' },
  font200Ms: { file: 'tests/font/s05.pw.ts', title: 'S-05 200 glyph OTF and WOFF2 build' },
  import2MbParseMs: { file: 'tests/import/s07.pw.ts', title: 'S-07 parses near-limit' },
  autosaveFlushMs: { file: 'tests/performance/budgets.pw.ts', title: 'autosave flush' },
  memory500Bytes: { file: 'tests/performance/budgets.pw.ts', title: 'memory with 500 icons' },
  liveThumbnails: { file: 'tests/performance/budgets.pw.ts', title: 'memory with 500 icons' },
};
