import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Build-time flags (types/build-flags.d.ts): tests run with every feature in.
  define: { __ICONFORGE_TRACER__: 'true' },
  test: { globalSetup: ['./tests/global-setup.ts'] },
});
