// Renders the PWA icon PNGs from the committed SVG sources with the pinned resvg WASM (deterministic).
// Run `node scripts/generate-pwa-icons.mjs` after editing apps/web/public/icons/*.svg and commit the PNGs.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { initWasm, Resvg } from '../packages/export-raster/node_modules/@resvg/resvg-wasm/index.mjs';

await initWasm(readFileSync(resolve('packages/export-raster/node_modules/@resvg/resvg-wasm/index_bg.wasm')));
const icons = resolve('apps/web/public/icons');
for (const [source, size, target] of [['icon.svg', 192, 'icon-192.png'], ['icon.svg', 512, 'icon-512.png'],
  ['icon-maskable.svg', 512, 'icon-maskable-512.png']]) {
  const png = new Resvg(readFileSync(resolve(icons, source)), { fitTo: { mode: 'width', value: size } }).render().asPng();
  writeFileSync(resolve(icons, target), png);
}
