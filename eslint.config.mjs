import nx from '@nx/eslint-plugin';
import parser from '@typescript-eslint/parser';

export default [
  {
    files: ['packages/**/*.ts', 'apps/**/*.ts'],
    ignores: ['**/*.d.ts'],
    languageOptions: { parser, parserOptions: { ecmaVersion: 2022, sourceType: 'module' } },
    plugins: { '@nx': nx },
    rules: {
      '@nx/enforce-module-boundaries': ['error', {
        enforceBuildableLibDependency: false,
        allow: [],
        depConstraints: [
          { sourceTag: 'layer:model', onlyDependOnLibsWithTags: ['layer:model'] },
          { sourceTag: 'layer:commands', onlyDependOnLibsWithTags: ['layer:model', 'layer:geometry', 'layer:rules', 'layer:commands'] },
          { sourceTag: 'layer:application', onlyDependOnLibsWithTags: ['layer:model', 'layer:commands', 'layer:rules', 'layer:compiler-core', 'layer:application'] },
          { sourceTag: 'layer:export-svg', onlyDependOnLibsWithTags: ['layer:model', 'layer:export-svg'] },
          { sourceTag: 'layer:compiler-core', onlyDependOnLibsWithTags: ['layer:model', 'layer:geometry', 'layer:export-svg', 'layer:import-svg', 'layer:export-raster', 'layer:export-ico', 'layer:export-font', 'layer:export-framework', 'layer:compiler-core'] },
          { sourceTag: 'layer:editor-core', onlyDependOnLibsWithTags: ['layer:model', 'layer:commands', 'layer:application', 'layer:editor-core'] },
          { sourceTag: 'layer:cli', onlyDependOnLibsWithTags: ['layer:model', 'layer:commands', 'layer:application', 'layer:rules', 'layer:compiler-core', 'layer:import-svg', 'layer:export-raster', 'layer:outline', 'layer:persistence', 'layer:automation', 'layer:trace', 'layer:plugin-sdk', 'layer:cli'] },
          { sourceTag: 'layer:automation', onlyDependOnLibsWithTags: ['layer:model', 'layer:commands', 'layer:application', 'layer:rules', 'layer:automation'] },
          { sourceTag: 'layer:geometry', onlyDependOnLibsWithTags: ['layer:model', 'layer:geometry'] },
          { sourceTag: 'layer:rules', onlyDependOnLibsWithTags: ['layer:model', 'layer:geometry', 'layer:rules'] },
          { sourceTag: 'layer:web', onlyDependOnLibsWithTags: ['layer:model', 'layer:commands', 'layer:application', 'layer:editor-core', 'layer:geometry', 'layer:persistence', 'layer:compiler-core', 'layer:rules', 'layer:export-svg', 'layer:import-svg', 'layer:export-raster', 'layer:geometry-paper', 'layer:outline', 'layer:trusted-worker', 'layer:automation', 'layer:recipes', 'layer:trace', 'layer:sketch', 'layer:web'] },
          { sourceTag: 'layer:import-svg', onlyDependOnLibsWithTags: ['layer:model', 'layer:geometry', 'layer:geometry-paper', 'layer:trusted-worker', 'layer:import-svg'] },
          { sourceTag: 'layer:trusted-worker', onlyDependOnLibsWithTags: ['layer:trusted-worker'] },
          { sourceTag: 'layer:geometry-paper', onlyDependOnLibsWithTags: ['layer:model', 'layer:geometry', 'layer:geometry-paper'] },
          { sourceTag: 'layer:outline', onlyDependOnLibsWithTags: ['layer:model', 'layer:outline-wasm', 'layer:outline'] },
          { sourceTag: 'layer:outline-wasm', onlyDependOnLibsWithTags: ['layer:outline-wasm'] },
          { sourceTag: 'layer:export-raster', onlyDependOnLibsWithTags: ['layer:export-raster'] },
          { sourceTag: 'layer:export-ico', onlyDependOnLibsWithTags: ['layer:export-raster', 'layer:export-ico'] },
          { sourceTag: 'layer:export-font', onlyDependOnLibsWithTags: ['layer:model', 'layer:export-font'] },
          // Framework generators read compiled SVG text only (COMPILER_EXPORTS "Framework packages"): no workspace imports.
          { sourceTag: 'layer:export-framework', onlyDependOnLibsWithTags: ['layer:export-framework'] },
          { sourceTag: 'layer:recipes', onlyDependOnLibsWithTags: ['layer:model', 'layer:recipes'] },
          { sourceTag: 'layer:persistence', onlyDependOnLibsWithTags: ['layer:model', 'layer:application', 'layer:persistence'] },
          // ADR-030: the clean-room tracer is a leaf: pure TypeScript, no workspace or third-party imports.
          { sourceTag: 'layer:trace', onlyDependOnLibsWithTags: ['layer:trace'] },
          // ADR-037: the sketch stroke engine is pure TypeScript; it may use project-model types and nothing else.
          { sourceTag: 'layer:sketch', onlyDependOnLibsWithTags: ['layer:model', 'layer:sketch'] },
          { sourceTag: 'layer:plugin-sdk', onlyDependOnLibsWithTags: ['layer:model', 'layer:plugin-sdk'] },
        ],
      }],
    },
  },
  {
    // CAI rule 6: transcendental math is forbidden in compiler-*, rules, export-* (determinism).
    files: ['packages/compiler-*/**/*.ts', 'packages/rules/**/*.ts', 'packages/export-*/**/*.ts', 'packages/recipes/**/*.ts',
      // ADR-030: traced output must be byte-identical in every engine.
      'packages/trace/**/*.ts',
      // ADR-037: sketched strokes must fit to byte-identical node data in every engine.
      'packages/sketch/**/*.ts',
      // ADR-028: gradient flattening must give byte-identical colours in every engine.
      'packages/import-svg/src/color.ts', 'packages/import-svg/src/gradient.ts', 'packages/import-svg/src/conversions.ts'],
    ignores: ['**/*.d.ts'],
    languageOptions: { parser, parserOptions: { ecmaVersion: 2022, sourceType: 'module' } },
    rules: {
      'no-restricted-properties': ['error', ...['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'sinh', 'cosh', 'tanh', 'asinh', 'acosh', 'atanh', 'pow', 'exp', 'expm1', 'log', 'log1p', 'log2', 'log10', 'cbrt', 'hypot'].map((property) => ({
        object: 'Math', property, message: 'Transcendental Math is forbidden in compiler/rules/exporter/recipe/trace/sketch packages (CODING_AGENT_INSTRUCTIONS rule 6).',
      }))],
      // ADR-007: recipes are declarative; nothing in the evaluator may execute strings.
      'no-eval': 'error', 'no-implied-eval': 'error', 'no-new-func': 'error',
    },
  },
  {
    // ADR-028: `**` is Math.pow in disguise (not correctly rounded for non-integer exponents) in the colour transfer code.
    files: ['packages/import-svg/src/color.ts', 'packages/import-svg/src/gradient.ts', 'packages/import-svg/src/conversions.ts',
      'packages/trace/**/*.ts', 'packages/sketch/**/*.ts'],
    languageOptions: { parser, parserOptions: { ecmaVersion: 2022, sourceType: 'module' } },
    rules: {
      'no-restricted-syntax': ['error', { selector: "BinaryExpression[operator='**'], AssignmentExpression[operator='**=']",
        message: 'Exponentiation is forbidden in the deterministic colour code (CODING_AGENT_INSTRUCTIONS rule 6).' }],
    },
  },
];
