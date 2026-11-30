import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

/**
 * fflate writes DOS timestamps from local-time getters, so ZIP bytes (and every golden hash) used to depend on the TZ of
 * the machine. Re-run the archive and compiler golden suites in child processes with fixed, far-apart time zones.
 */
const SUITES = ['packages/persistence/src/project-archive.test.ts', 'packages/persistence/src/file-save.test.ts', 'tests/fixtures/compiler/golden.test.ts'];

describe('ZIP output is timezone independent', () => {
  for (const tz of ['Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Auckland']) {
    it(`archive and compiler golden suites pass under TZ=${tz}`, () => {
      const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...SUITES], {
        env: { ...process.env, TZ: tz }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
      });
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    }, 240_000);
  }
});
