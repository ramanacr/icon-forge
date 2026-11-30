import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Plugin } from 'esbuild';

/**
 * Test bundles name the import worker like the production bundler does (`worker-<8 chars>.js`) so the named Trusted Types
 * allowlist in `@iconforge/trusted-worker` applies unchanged (B-12): esbuild leaves `new URL('./worker.js', import.meta.url)` alone,
 * and a plain `worker.js` is correctly refused.
 */
export const TEST_WORKER_FILE = 'worker-TEST0001.js';
export const TEST_WORKER_ENTRY = 'worker-TEST0001';

export const workerNamePlugin: Plugin = {
  name: 'worker-name',
  setup(builder) {
    builder.onLoad({ filter: /import-svg[\\/]src[\\/]browser\.ts$/ }, async args => ({
      contents: (await readFile(args.path, 'utf8')).replace("'./worker.js'", `'./${TEST_WORKER_FILE}'`), loader: 'ts', resolveDir: dirname(args.path) }));
  },
};
