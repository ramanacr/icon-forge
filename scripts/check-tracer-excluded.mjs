// Fails when a build still contains the clean-room bitmap tracer (ADR-030). The release workflow runs it on the CLI package and the
// web files while the tracer is left out of release builds (ICONFORGE_TRACER=off) until its legal review (BLOCKERS.md H-06) is
// recorded. The markers are validation codes that only `@iconforge/trace` and the CLI's trace adapter contain, so they survive
// minification; checking for them catches a static import that would pull the tracer back into a release.
// Usage: node scripts/check-tracer-excluded.mjs <dir-or-file>...
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

const MARKERS = ['trace.option-invalid', 'trace.image-invalid'];
const CODE = new Set(['.js', '.mjs', '.cjs', '.map']);

function* files(path) {
  if (statSync(path).isDirectory()) for (const name of readdirSync(path).sort()) yield* files(join(path, name));
  else if (CODE.has(extname(path))) yield path;
}

const roots = process.argv.slice(2);
if (roots.length === 0) throw new Error('Usage: check-tracer-excluded.mjs <dir-or-file>...');
let checked = 0;
const found = [];
for (const root of roots) {
  for (const file of files(root)) {
    checked += 1;
    const text = readFileSync(file, 'utf8');
    for (const marker of MARKERS) if (text.includes(marker)) found.push(`${file}: contains "${marker}"`);
  }
}
if (checked === 0) throw new Error(`No JavaScript files under ${roots.join(', ')}`);
if (found.length > 0) {
  process.stderr.write(`The tracer is still in this build:\n${found.join('\n')}\n`);
  process.exit(1);
}
process.stdout.write(`Tracer excluded: ${checked} files checked\n`);
