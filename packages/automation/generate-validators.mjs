// Precompiles the static tool input schemas (src/tools.ts) into standalone validators so no adapter compiles schemas at
// runtime: the browser CSP has no 'unsafe-eval', and WebMCP must validate exactly as the MCP server does.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import standaloneCode from 'ajv/dist/standalone/index.js';
import { TOOLS } from './src/tools.ts';

const root = dirname(fileURLToPath(import.meta.url));
const ajv = new Ajv({ code: { source: true, esm: true }, strict: true, strictTypes: false, strictRequired: false, allErrors: false,
  // Code-unit lengths: keeps the output free of ajv runtime requires, which standalone ESM cannot import.
  unicode: false, logger: { log() {}, warn() {}, error: console.error } });
const exports = {};
for (const tool of TOOLS) {
  const id = tool.name.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
  ajv.addSchema(tool.inputSchema, tool.name);
  exports[id] = tool.name;
}
const content = `${standaloneCode(ajv, exports)}\n`;
const path = join(root, 'src/tools.validator.mjs');
if (process.argv.includes('--check')) {
  if (readFileSync(path, 'utf8') !== content) throw new Error('src/tools.validator.mjs is stale; run node packages/automation/generate-validators.mjs');
} else writeFileSync(path, content);
