/**
 * Build-time flags, replaced by the bundler (`define` in angular.json, apps/cli/build.mjs and vitest.config.ts).
 *
 * `__ICONFORGE_TRACER__`: whether the clean-room bitmap tracer (ADR-030) is in this build. It is `true` in development, CI and
 * tests, and `false` in release builds until the legal review (BLOCKERS.md H-06) is recorded. When it is `false` the bundler
 * drops the tracer's code: every use sits behind this constant, and the tracer is only ever loaded with a dynamic `import()`.
 */
declare const __ICONFORGE_TRACER__: boolean;
