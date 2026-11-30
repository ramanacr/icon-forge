import { readFileSync, readdirSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = resolve(process.argv[2] ?? 'dist/web/browser');
const html = readFileSync(resolve(root, 'index.html'), 'utf8');

function assets(tag, attribute) {
  return [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>`, 'gi'))]
    .map(([element]) => element.match(new RegExp(`\\b${attribute}="([^"]+)"`, 'i'))?.[1])
    .filter(Boolean);
}

const scripts = assets('script', 'src');
const styles = [...html.matchAll(/<link\b[^>]*>/gi)]
  .filter(([element]) => /\brel="stylesheet"/i.test(element))
  .map(([element]) => element.match(/\bhref="([^"]+)"/i)?.[1])
  .filter(Boolean);

if (!scripts.length || !styles.length) throw new Error('Built index is missing shell JS or CSS assets');

function compressedBytes(files) {
  return files.reduce((total, file) => {
    if (!/^[A-Za-z0-9._/-]+$/.test(file) || file.startsWith('/')) throw new Error(`Invalid shell asset: ${file}`);
    const path = resolve(root, file);
    if (!path.startsWith(`${root}${sep}`)) throw new Error(`Shell asset escapes build directory: ${file}`);
    return total + gzipSync(readFileSync(path)).byteLength;
  }, 0);
}

for (const [label, files, limit] of [['JS', scripts, 500], ['CSS', styles, 60]]) {
  const bytes = compressedBytes(files);
  const kib = (bytes / 1024).toFixed(2);
  process.stdout.write(`Initial shell ${label}: ${kib} KiB gzip / ${limit} KiB budget\n`);
  if (bytes > limit * 1024) throw new Error(`Initial shell ${label} exceeds its compressed budget`);
}

// BROWSER_AND_PERFORMANCE_BUDGETS: the Paper.js adapter is its own lazy chunk (≤ 120 KB), loaded by the
// import worker only for clip-path flattening; everything else outside the shell is the editor runtime.
const lazyFiles = readdirSync(root).filter(file => file.endsWith('.js') && !scripts.includes(file));
const paperScripts = lazyFiles.filter(file => readFileSync(resolve(root, file), 'utf8').includes('PaperScope'));
if (paperScripts.length > 1) throw new Error(`Paper.js is bundled into several chunks: ${paperScripts.join(', ')}`);
if (paperScripts.length) {
  const paperBytes = compressedBytes(paperScripts);
  process.stdout.write(`Paper.js adapter lazy JS: ${(paperBytes / 1024).toFixed(2)} KiB gzip / 120 KiB budget\n`);
  if (paperBytes > 120 * 1024) throw new Error('Paper.js adapter chunk exceeds its compressed budget');
}
// WU-22: the compiler worker (compile pipeline + resvg JS glue) is loaded on first export; the resvg WASM (<= 1.5 MB)
// is a separate runtime asset fetched only by raster targets. Neither may leak into the shell.
const compilerWorkers = lazyFiles.filter(file => readFileSync(resolve(root, file), 'utf8').includes('raster.wasm-unavailable: HTTP'));
if (compilerWorkers.length !== 1) throw new Error(`Expected exactly one compiler worker chunk, found ${compilerWorkers.length}`);
const compilerBytes = compressedBytes(compilerWorkers);
process.stdout.write(`Compiler worker lazy JS: ${(compilerBytes / 1024).toFixed(2)} KiB gzip / 100 KiB budget\n`);
if (compilerBytes > 100 * 1024) throw new Error('Compiler worker chunk exceeds its compressed budget');
if (scripts.some(file => readFileSync(resolve(root, file), 'utf8').includes('raster.wasm-unavailable: HTTP'))) throw new Error('Compiler worker code leaked into the shell');
const wasmPath = resolve(root, 'assets/resvg/index_bg.wasm');
const wasmBytes = gzipSync(readFileSync(wasmPath)).byteLength;
process.stdout.write(`resvg WASM runtime asset: ${(wasmBytes / 1024).toFixed(2)} KiB gzip / 1536 KiB budget\n`);
if (wasmBytes > 1536 * 1024) throw new Error('resvg WASM exceeds its compressed budget');
const lazyScripts = lazyFiles.filter(file => !paperScripts.includes(file) && !compilerWorkers.includes(file));
const lazyBytes = compressedBytes(lazyScripts);
process.stdout.write(`Editor lazy JS: ${(lazyBytes / 1024).toFixed(2)} KiB gzip / 350 KiB budget\n`);
if (lazyBytes > 350 * 1024) throw new Error('Editor lazy JS exceeds its compressed budget');
