import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUDGET, CHECKS } from './budgets.js';

/** WU-36: every documented budget row has an automated check, and every perf check is isolated behind the @perf tag. */
describe('performance budget coverage', () => {
  const spec = readFileSync('icon-platform-engineering/implementation/BROWSER_AND_PERFORMANCE_BUDGETS.md', 'utf8');

  it('names an enforcing test for every budget, and the test exists and is tagged @perf', () => {
    expect(Object.keys(CHECKS).sort()).toEqual(Object.keys(BUDGET).sort());
    for (const [row, check] of Object.entries(CHECKS)) {
      const source = readFileSync(check.file, 'utf8');
      const line = source.split('\n').find(text => /^\s*test\(/.test(text) && text.includes(check.title));
      expect(line, `${row}: "${check.title}" in ${check.file}`).toBeDefined();
      expect(line, `${row} must carry @perf`).toContain('@perf');
    }
  });

  it('keeps the spec table and the budget values in step', () => {
    const rows = spec.split('\n').filter(line => line.startsWith('| ') && !line.startsWith('|---') && !line.startsWith('| Operation'));
    expect(rows).toHaveLength(14);
    for (const needle of ['≤ 2.5 s', '≤ 1.0 s', '≤ 50 ms', '≤ 500 ms', '≤ 2 s', '≤ 250 ms', '≤ 15 ms', '≤ 3 s', '≤ 300 ms', '≤ 30 ms', '≤ 350 MB']) {
      expect(spec, needle).toContain(needle);
    }
    expect(BUDGET).toMatchObject({ coldShellMs: 2_500, open100Ms: 1_000, commandApplyUndoMs: 50, styleDryRun100Ms: 500,
      validate500Ms: 2_000, compile100Ms: 2_000, raster512Ms: 250, outlineMs: 15, font200Ms: 3_000, import2MbParseMs: 300,
      autosaveFlushMs: 30, liveThumbnails: 300 });
  });
});
