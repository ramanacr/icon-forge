import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { generateSchema } from '../../scripts/schema-tools.mjs';

generateSchema({
  root: dirname(fileURLToPath(import.meta.url)),
  source: 'src/types.ts', type: 'IconRecipeV1', name: 'recipe',
  check: process.argv.includes('--check'),
});
