import { existsSync, readFileSync, readdirSync } from 'node:fs';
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

// BROWSER_AND_PERFORMANCE_BUDGETS: the Paper.js adapter is a lazy chunk (≤ 120 KB each). Two workers carry their own copy:
// the import worker (clip-path flattening) and the Expert Boolean worker (WU-25); neither is loaded by Beginner.
const lazyFiles = readdirSync(root).filter(file => file.endsWith('.js') && !scripts.includes(file));
const paperScripts = lazyFiles.filter(file => readFileSync(resolve(root, file), 'utf8').includes('PaperScope'));
if (paperScripts.length > 2) throw new Error(`Paper.js is bundled into more than the import and Boolean workers: ${paperScripts.join(', ')}`);
for (const file of paperScripts) {
  const paperBytes = compressedBytes([file]);
  process.stdout.write(`Paper.js adapter lazy JS (${file}): ${(paperBytes / 1024).toFixed(2)} KiB gzip / 120 KiB budget\n`);
  if (paperBytes > 120 * 1024) throw new Error('Paper.js adapter chunk exceeds its compressed budget');
}
if (scripts.some(file => readFileSync(resolve(root, file), 'utf8').includes('PaperScope'))) throw new Error('Paper.js leaked into the shell');
// WU-22: the compiler worker (compile pipeline + resvg JS glue) is loaded on first export; the resvg WASM (<= 1.5 MB)
// is a separate runtime asset fetched only by raster targets. Neither may leak into the shell.
const compilerWorkers = lazyFiles.filter(file => readFileSync(resolve(root, file), 'utf8').includes('raster.wasm-unavailable: HTTP'));
if (compilerWorkers.length !== 1) throw new Error(`Expected exactly one compiler worker chunk, found ${compilerWorkers.length}`);
// Chunks the compiler worker imports statically (shared with its lazy font chunk) count towards the worker's budget.
// Only files that exist in the build count: the framework generators carry `from './runtime.js'` as text in their templates.
const staticImportsOf = file => [...readFileSync(resolve(root, file), 'utf8').matchAll(/(?:from|import)\s*["'](\.\/[A-Za-z0-9_-]+\.js)["']/g)]
  .map(match => match[1].slice(2)).filter(child => existsSync(resolve(root, child)));
for (const file of [...compilerWorkers]) for (const child of staticImportsOf(file)) if (!compilerWorkers.includes(child)) compilerWorkers.push(child);
const compilerBytes = compressedBytes(compilerWorkers);
process.stdout.write(`Compiler worker lazy JS: ${(compilerBytes / 1024).toFixed(2)} KiB gzip / 100 KiB budget\n`);
if (compilerBytes > 100 * 1024) throw new Error('Compiler worker chunk exceeds its compressed budget');
if (scripts.some(file => readFileSync(resolve(root, file), 'utf8').includes('raster.wasm-unavailable: HTTP'))) throw new Error('Compiler worker code leaked into the shell');
const wasmPath = resolve(root, 'assets/resvg/index_bg.wasm');
const wasmBytes = gzipSync(readFileSync(wasmPath)).byteLength;
process.stdout.write(`resvg WASM runtime asset: ${(wasmBytes / 1024).toFixed(2)} KiB gzip / 1536 KiB budget\n`);
if (wasmBytes > 1536 * 1024) throw new Error('resvg WASM exceeds its compressed budget');
// WU-31: font compiles load a separate chunk graph from the compiler worker (font profile compiler + opentype.js, the
// WOFF2 glue and outline glue). Those chunks plus the WOFF2 encoder WASM share the 700 KB gzip font budget.
const importsOf = file => [...readFileSync(resolve(root, file), 'utf8').matchAll(/import\(\s*["'](\.\/[A-Za-z0-9_-]+\.js)["']\s*\)/g)].map(match => match[1].slice(2));
const fontRoots = lazyFiles.filter(file => readFileSync(resolve(root, file), 'utf8').includes('font.css-prefix.invalid'));
if (fontRoots.length !== 1) throw new Error(`Expected exactly one font compiler chunk, found ${fontRoots.length}`);
const fontChunks = new Set([...fontRoots, ...compilerWorkers.flatMap(importsOf).filter(file => readFileSync(resolve(root, file), 'utf8').includes('outline_json'))]);
for (const file of [...fontChunks]) for (const child of importsOf(file)) fontChunks.add(child);
const woff2Wasm = gzipSync(readFileSync(resolve(root, 'assets/woff2/encoder.wasm'))).byteLength;
const fontBytes = compressedBytes([...fontChunks]) + woff2Wasm;
process.stdout.write(`Font compiler lazy JS + WOFF2 WASM: ${(fontBytes / 1024).toFixed(2)} KiB gzip / 700 KiB budget\n`);
if (fontBytes > 700 * 1024) throw new Error('Font compiler and encoder WASM exceed their compressed budget');
if (scripts.some(file => readFileSync(resolve(root, file), 'utf8').includes('font.css-prefix.invalid'))) throw new Error('Font compiler leaked into the shell');
if (compilerWorkers.some(file => readFileSync(resolve(root, file), 'utf8').includes('font.css-prefix.invalid'))) throw new Error('Font compiler is not lazy inside the compiler worker');
// WU-26: the outline worker, its WASM glue and the Expert geometry client are separate lazy chunks; the outline WASM
// (S-03 budget: adapter + WASM <= 250 KB gzip) is a runtime asset fetched only when Outline stroke runs.
const outlineScripts = lazyFiles.filter(file => !fontChunks.has(file) && !compilerWorkers.includes(file) && /outline\.wasm-unavailable|iconforge_outline_wasm|outline_json/.test(readFileSync(resolve(root, file), 'utf8')));
if (outlineScripts.length < 1) throw new Error('Expected an outline worker chunk');
const outlineWasm = gzipSync(readFileSync(resolve(root, 'assets/outline/iconforge_outline_wasm_bg.wasm'))).byteLength;
const outlineBytes = compressedBytes(outlineScripts) + outlineWasm;
process.stdout.write(`Outline worker + WASM: ${(outlineBytes / 1024).toFixed(2)} KiB gzip / 250 KiB budget\n`);
if (outlineBytes > 250 * 1024) throw new Error('Outline worker and WASM exceed their compressed budget');
if (scripts.some(file => /outline\.wasm-unavailable|outline_json/.test(readFileSync(resolve(root, file), 'utf8')))) throw new Error('Outline worker code leaked into the shell');
// WU-27: the live SVG editor (component, source helpers, reconciliation) is its own deferred chunk, loaded when the SVG tab opens.
const sourceEditors = lazyFiles.filter(file => !paperScripts.includes(file) && readFileSync(resolve(root, file), 'utf8').includes('svg-source-status'));
if (sourceEditors.length !== 1) throw new Error(`Expected exactly one SVG editor chunk, found ${sourceEditors.length}`);
const sourceBytes = compressedBytes(sourceEditors);
process.stdout.write(`SVG source editor lazy JS: ${(sourceBytes / 1024).toFixed(2)} KiB gzip / 40 KiB budget\n`);
if (sourceBytes > 40 * 1024) throw new Error('SVG source editor chunk exceeds its compressed budget');
if (scripts.some(file => readFileSync(resolve(root, file), 'utf8').includes('svg-source-status'))) throw new Error('SVG editor leaked into the shell');
// WU-28/29: the command palette (component plus command registry) and the Components/Variants docks are separate deferred chunks.
const chunkWith = marker => lazyFiles.filter(file => !paperScripts.includes(file) && readFileSync(resolve(root, file), 'utf8').includes(marker));
const paletteChunks = [...new Set([...chunkWith('palette-option-'), ...chunkWith('dock.validation')])];
const componentChunks = chunkWith('data-components-panel');
// WU-32: the Font Lab dock (settings, glyph table, preview grid, verification harness) is its own deferred chunk.
const fontLabChunks = chunkWith('data-font-lab');
// WU-41: the recipe editor and proposal gateway (recipe schema validator, quantized evaluator, proposal review, panel) is its own deferred chunk.
const recipeChunks = chunkWith('data-recipe-panel');
for (const [label, files, limit, marker] of [['Command palette', paletteChunks, 24, 'palette-option-'], ['Components and variants docks', componentChunks, 40, 'data-components-panel'], ['Font Lab dock', fontLabChunks, 40, 'data-font-lab'], ['Recipe editor and AI proposal gateway', recipeChunks, 48, 'data-recipe-panel']]) {
  if (!files.length) throw new Error(`Expected a ${label} chunk`);
  const bytes = compressedBytes(files);
  process.stdout.write(`${label} lazy JS: ${(bytes / 1024).toFixed(2)} KiB gzip / ${limit} KiB budget\n`);
  if (bytes > limit * 1024) throw new Error(`${label} chunk exceeds its compressed budget`);
  if (scripts.some(file => readFileSync(resolve(root, file), 'utf8').includes(marker))) throw new Error(`${label} leaked into the shell`);
}
// ADR-030 (T2): Trace image. The dialog (with the slider control and its styles) and the module worker (bitmap decoding, the clean-room
// tracer and the SVG writer) are two lazy chunks, fetched on first use; together they have their own budget and stay out of the shell
// and out of the editor's lazy total.
const traceDialogChunks = chunkWith('Traced result preview');
const traceWorkerChunks = chunkWith('trace.option-invalid');
// A build without the tracer (angular.json configuration `no-tracer`, types/build-flags.d.ts) has neither chunk.
if (traceDialogChunks.length === 0 && traceWorkerChunks.length === 0) process.stdout.write('Trace image: not in this build\n');
else {
  if (traceDialogChunks.length !== 1 || traceWorkerChunks.length !== 1) throw new Error('Expected one Trace image dialog chunk and one Trace image worker chunk');
  const traceBytes = compressedBytes([...traceDialogChunks, ...traceWorkerChunks]);
  process.stdout.write(`Trace image dialog (${(compressedBytes(traceDialogChunks) / 1024).toFixed(2)} KiB) + worker with tracer (${(compressedBytes(traceWorkerChunks) / 1024).toFixed(2)} KiB) lazy JS: ${(traceBytes / 1024).toFixed(2)} KiB gzip / 40 KiB budget\n`);
  if (traceBytes > 40 * 1024) throw new Error('Trace image chunks exceed their compressed budget');
}
for (const marker of ['Traced result preview', 'trace.option-invalid']) if (scripts.some(file => readFileSync(resolve(root, file), 'utf8').includes(marker))) throw new Error('Trace image code leaked into the shell');
if (traceDialogChunks.some(file => readFileSync(resolve(root, file), 'utf8').includes('trace.option-invalid'))) throw new Error('The tracer is bundled into the dialog chunk instead of staying in the worker');
// ADR-037 (D2): the Draw screen (canvas, background picture, hit testing) and the sketch stroke engine load on first use. Their chunks
// have their own budget and stay out of the shell and out of the editor's lazy total. `data-draw-announcement` marks the screen,
// `keyline-circle` the engine.
const drawScreenChunks = chunkWith('data-draw-announcement');
const drawChunks = [...new Set([...drawScreenChunks, ...chunkWith('keyline-circle')])];
if (drawScreenChunks.length !== 1) throw new Error(`Expected exactly one Draw screen chunk, found ${drawScreenChunks.length}`);
const drawBytes = compressedBytes(drawChunks);
process.stdout.write(`Draw screen with sketch engine lazy JS: ${(drawBytes / 1024).toFixed(2)} KiB gzip / 40 KiB budget\n`);
if (drawBytes > 40 * 1024) throw new Error('Draw screen chunks exceed their compressed budget');
if (scripts.some(file => /data-draw-announcement|keyline-circle/.test(readFileSync(resolve(root, file), 'utf8')))) throw new Error('Draw screen code leaked into the shell');
// ADR-037 (D4): the smooth drawing tools (curvature pen, smooth brush, selection, shape builder) load when one of them is first chosen,
// so they have their own bucket, outside both the Draw screen's and the editor's lazy totals. `data-draw-smooth` marks the chunk.
const drawToolChunks = chunkWith('data-draw-smooth');
if (drawToolChunks.length !== 1) throw new Error(`Expected exactly one smooth drawing tools chunk, found ${drawToolChunks.length}`);
const drawToolBytes = compressedBytes(drawToolChunks);
process.stdout.write(`Smooth drawing tools lazy JS: ${(drawToolBytes / 1024).toFixed(2)} KiB gzip / 16 KiB budget\n`);
if (drawToolBytes > 16 * 1024) throw new Error('Smooth drawing tools chunk exceeds its compressed budget');
if ([...scripts, ...drawChunks].some(file => readFileSync(resolve(root, file), 'utf8').includes('data-draw-smooth'))) throw new Error('Smooth drawing tools leaked into the shell or the Draw screen');
// WU-39: the experimental WebMCP adapter (shared automation session + precompiled tool validators) loads only with its
// flag on and a browser model context; it must never reach the shell.
const webMcpChunks = chunkWith('tool.input.invalid');
if (webMcpChunks.length !== 1) throw new Error(`Expected exactly one WebMCP chunk, found ${webMcpChunks.length}`);
const webMcpBytes = compressedBytes(webMcpChunks);
process.stdout.write(`WebMCP adapter lazy JS: ${(webMcpBytes / 1024).toFixed(2)} KiB gzip / 30 KiB budget\n`);
if (webMcpBytes > 30 * 1024) throw new Error('WebMCP adapter chunk exceeds its compressed budget');
if (scripts.some(file => readFileSync(resolve(root, file), 'utf8').includes('tool.input.invalid'))) throw new Error('WebMCP adapter leaked into the shell');
// WU-35: Angular's service worker (ngsw-worker.js, safety-worker.js) is its own script with its own budget; it never loads in the page.
const serviceWorkers = lazyFiles.filter(file => file === 'ngsw-worker.js' || file === 'safety-worker.js');
if (serviceWorkers.length !== 2) throw new Error('Expected the Angular service worker scripts in the build');
const serviceWorkerBytes = compressedBytes(serviceWorkers);
process.stdout.write(`Service worker JS: ${(serviceWorkerBytes / 1024).toFixed(2)} KiB gzip / 30 KiB budget\n`);
if (serviceWorkerBytes > 30 * 1024) throw new Error('Service worker exceeds its compressed budget');
const lazyScripts = lazyFiles.filter(file => !serviceWorkers.includes(file) && !paperScripts.includes(file) && !fontChunks.has(file) && !compilerWorkers.includes(file) && !compilerWorkers.includes(file) && !outlineScripts.includes(file) && !sourceEditors.includes(file)
  && !paletteChunks.includes(file) && !componentChunks.includes(file) && !fontLabChunks.includes(file) && !recipeChunks.includes(file) && !webMcpChunks.includes(file)
  && !traceDialogChunks.includes(file) && !traceWorkerChunks.includes(file) && !drawChunks.includes(file) && !drawToolChunks.includes(file));
const lazyBytes = compressedBytes(lazyScripts);
process.stdout.write(`Editor lazy JS: ${(lazyBytes / 1024).toFixed(2)} KiB gzip / 350 KiB budget\n`);
if (lazyBytes > 350 * 1024) throw new Error('Editor lazy JS exceeds its compressed budget');
