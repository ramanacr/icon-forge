// Clean-room tracer evaluation (ADR-030), report only: traces bundled starter icons and writes evaluation.md, evaluation.json,
// comparison grids and traced SVGs to the output directory. Also measures the minified, gzipped size of @iconforge/trace.
// Usage: node scripts/trace-eval.mjs <out-dir>
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const outDir = resolve(process.argv[2] ?? 'trace-eval');
const work = mkdtempSync(join(tmpdir(), 'iconforge-trace-eval-'));
try {
  const size = await build({ entryPoints: [resolve('packages/trace/src/index.ts')], bundle: true, minify: true, format: 'esm',
    platform: 'neutral', target: 'es2022', write: false, logLevel: 'warning' });
  const minified = size.outputFiles[0].contents;
  writeFileSync(join(work, 'package.json'), '{"type":"module"}');
  await build({ entryPoints: [resolve('tests/fixtures/trace/evaluate.ts')], bundle: true, format: 'esm', platform: 'node',
    target: 'es2022', outfile: join(work, 'evaluate.js'), logLevel: 'warning' });
  const { runEvaluation } = await import(pathToFileURL(join(work, 'evaluate.js')).href);
  await runEvaluation(outDir, gzipSync(minified, { level: 9 }).length, minified.length);
  process.stdout.write(`Wrote ${outDir}\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
