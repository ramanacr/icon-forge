// Stages the publishable `@iconforge/cli` npm package from the built single-file bundle (release workflow).
// Usage: node scripts/prepare-cli-package.mjs <semver> [outDir]
import { copyFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version ?? '')) throw new Error('Usage: prepare-cli-package.mjs <semver> [outDir]');
const out = resolve(process.argv[3] ?? 'dist/npm-cli');
const bundle = resolve('apps/cli/dist/iconforge.mjs');
if (!existsSync(bundle)) throw new Error('Build the CLI first: pnpm --filter @iconforge/cli build');
mkdirSync(resolve(out, 'dist'), { recursive: true });
copyFileSync(bundle, resolve(out, 'dist/iconforge.mjs'));
copyFileSync(resolve('LICENSE'), resolve(out, 'LICENSE'));
writeFileSync(resolve(out, 'package.json'), `${JSON.stringify({
  name: '@iconforge/cli', version, description: 'IconForge CLI and MCP stdio server', license: 'MIT', type: 'module',
  bin: { iconforge: './dist/iconforge.mjs' }, files: ['dist', 'LICENSE'], engines: { node: '>=24 <25' },
  publishConfig: { access: 'public', provenance: true },
}, null, 2)}\n`);
writeFileSync(resolve(out, 'README.md'), '# @iconforge/cli\n\nValidate, fix and compile IconForge projects, and run the MCP stdio server: `iconforge --help`.\n');
process.stdout.write(`Staged @iconforge/cli@${version} in ${out}\n`);
