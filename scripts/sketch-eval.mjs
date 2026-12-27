// Sketch stroke engine evaluation (ADR-037), report only: renders the synthetic recordings (raw grey under the fitted black,
// over the keylines) to <out-dir>/grid.png, writes evaluation.md (recognition, deviation, timing) and measures the minified,
// gzipped size of @iconforge/sketch.
// Usage: node scripts/sketch-eval.mjs <out-dir>
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const outDir = resolve(process.argv[2] ?? 'sketch-eval');
const work = mkdtempSync(join(tmpdir(), 'iconforge-sketch-eval-'));
try {
  const size = await build({ entryPoints: [resolve('packages/sketch/src/index.ts')], bundle: true, minify: true, format: 'esm',
    platform: 'neutral', target: 'es2022', write: false, logLevel: 'warning' });
  const minified = size.outputFiles[0].contents;
  writeFileSync(join(work, 'package.json'), '{"type":"module"}');
  await build({ entryPoints: [resolve('tests/fixtures/sketch/evaluate.ts')], bundle: true, format: 'esm', platform: 'node',
    target: 'es2022', outfile: join(work, 'evaluate.js'), logLevel: 'warning' });
  const { runEvaluation } = await import(pathToFileURL(join(work, 'evaluate.js')).href);
  await runEvaluation(outDir, gzipSync(minified, { level: 9 }).length, minified.length);
  process.stdout.write(`Wrote ${outDir}\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
