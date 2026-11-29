import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assignPuaCodepoints, buildOtfFont, buildTtfFont, buildWoff2Font } from '../../packages/export-font/src/index.js';

type Pt = [number, number];
type Box = [number, number, number, number];
// Raster comparison uses a 50 px em with a 50-unit grid: 20 font units per pixel, integer baseline (40 px) and
// integer pixel edges, because WebKit rounds canvas text positions to whole pixels (see s05.pw.ts).
const vb: Box = [0, 0, 50, 50];
const m = (v: number): number => 2 * v + 1; // embed the 24-grid designs in the 50-unit grid on integer coordinates
const mp = (p: Pt): Pt => [m(p[0]), m(p[1])];
function grid<T extends { path: any[] }>(glyph: T): T {
  return { ...glyph, path: glyph.path.map((sub: any) => ({ ...sub, start: mp(sub.start), segments: sub.segments.map((seg: any) =>
    seg.k === 'L' ? { k: 'L', to: mp(seg.to) } : seg.k === 'Q' ? { k: 'Q', c: mp(seg.c), to: mp(seg.to) }
      : { k: 'C', c1: mp(seg.c1), c2: mp(seg.c2), to: mp(seg.to) }) })) };
}
const rect = (x1: number, y1: number, x2: number, y2: number, reverse = false) => ({ start: [x1, y1] as Pt, closed: true,
  segments: reverse ? [{ k: 'L' as const, to: [x1, y2] as Pt }, { k: 'L' as const, to: [x2, y2] as Pt }, { k: 'L' as const, to: [x2, y1] as Pt }]
    : [{ k: 'L' as const, to: [x2, y1] as Pt }, { k: 'L' as const, to: [x2, y2] as Pt }, { k: 'L' as const, to: [x1, y2] as Pt }] });
const blob0 = { name: 'blob', codepoint: 0xe001, viewBox: vb, path: [
  { start: [12, 2] as Pt, closed: true, segments: [
    { k: 'C' as const, c1: [20, 2] as Pt, c2: [22, 8] as Pt, to: [22, 12] as Pt },
    { k: 'C' as const, c1: [22, 22] as Pt, c2: [14, 22] as Pt, to: [12, 22] as Pt },
    { k: 'Q' as const, c: [2, 22] as Pt, to: [2, 12] as Pt },
    { k: 'C' as const, c1: [2, 6] as Pt, c2: [6, 2] as Pt, to: [12, 2] as Pt }] },
  { start: [9, 9] as Pt, closed: true, segments: [{ k: 'L' as const, to: [9, 15] as Pt },
    { k: 'C' as const, c1: [11, 17] as Pt, c2: [14, 17] as Pt, to: [15, 15] as Pt }, { k: 'L' as const, to: [15, 9] as Pt }] },
] };
const ring0 = { name: 'ring', codepoint: 0xe002, viewBox: vb, path: [rect(2, 2, 22, 22), rect(8, 8, 16, 16, true)] };
const compound0 = { name: 'compound', codepoint: 0xe003, viewBox: vb, path: [
  { start: [1, 1] as Pt, closed: true, segments: [{ k: 'L' as const, to: [11, 1] as Pt }, { k: 'Q' as const, c: [11, 11] as Pt, to: [1, 11] as Pt }] },
  { start: [13, 13] as Pt, closed: true, segments: [{ k: 'C' as const, c1: [23, 13] as Pt, c2: [23, 23] as Pt, to: [13, 23] as Pt }] },
  { start: [14, 2] as Pt, closed: true, segments: [{ k: 'L' as const, to: [22, 2] as Pt }, { k: 'L' as const, to: [18, 10] as Pt }] },
] };
const square0 = { name: 'square', codepoint: 0xe000, viewBox: vb, path: [rect(6, 6, 18, 18)] };
const blob = grid(blob0), ring = grid(ring0), compound = grid(compound0), square = grid(square0);
const base = { family: 'IconForge Breadth', unitsPerEm: 1000 as const };
const IOU_GATE = 0.98;
const DIRECT_CURVE_FLOOR = 0.97;

test('S-05 breadth: OTF, TTF and TTF-WOFF2 load via FontFace and match supersampled SVG geometry; bytes equal Node', async ({ page }, info) => {
  const wasm = readFileSync(resolve('packages/export-font/node_modules/woff2-encode-wasm/dist/encoder.wasm'));
  const glyphs = [square, blob, ring, compound];
  const input = { ...base, glyphs };
  const nodeOtf = buildOtfFont(input); const nodeTtf = buildTtfFont(input);
  const nodeWoff2Ttf = await buildWoff2Font(input, wasm, 'glyf');
  const bundle = await build({ entryPoints: [resolve('packages/export-font/src/index.ts')], bundle: true,
    write: false, minify: true, format: 'esm', platform: 'browser', target: 'es2022' });
  await page.goto('about:blank');
  await page.setContent('<meta http-equiv="Content-Security-Policy" content="script-src blob: \'wasm-unsafe-eval\'; font-src blob:">');
  const result = await page.evaluate(async ({ code, input, wasm }) => {
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    try {
      const compiler = await import(url) as any;
      const otf: Uint8Array = compiler.buildOtfFont(input); const ttf: Uint8Array = compiler.buildTtfFont(input);
      const woff2: Uint8Array = await compiler.buildWoff2Font(input, Uint8Array.from(wasm), 'glyf');
      const EM = 50, SS = 8, BASE = 40;
      const svgPath = (glyph: any): Path2D => {
        const path = new Path2D();
        for (const sub of glyph.path) {
          path.moveTo(sub.start[0], sub.start[1]);
          let cur = sub.start;
          for (const seg of sub.segments) {
            if (seg.k === 'L') path.lineTo(seg.to[0], seg.to[1]);
            else if (seg.k === 'Q') path.quadraticCurveTo(seg.c[0], seg.c[1], seg.to[0], seg.to[1]);
            else path.bezierCurveTo(seg.c1[0], seg.c1[1], seg.c2[0], seg.c2[1], seg.to[0], seg.to[1]);
            cur = seg.to;
          }
          void cur; path.closePath();
        }
        return path;
      };
      const reference = (glyph: any): number[] => {
        const big = document.createElement('canvas'); big.width = big.height = EM * SS;
        const context = big.getContext('2d')!;
        context.scale(SS, SS);
        context.fill(svgPath(glyph), 'nonzero');
        const data = context.getImageData(0, 0, EM * SS, EM * SS).data; const out: number[] = [];
        for (let y = 0; y < EM; y++) for (let x = 0; x < EM; x++) {
          let sum = 0;
          for (let dy = 0; dy < SS; dy++) for (let dx = 0; dx < SS; dx++) sum += data[(((y * SS + dy) * EM * SS) + x * SS + dx) * 4 + 3]!;
          out.push(sum / (SS * SS));
        }
        return out;
      };
      const render = (family: string, text: string, x = 0): number[] => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = EM;
        const context = canvas.getContext('2d')!;
        context.font = `${EM}px "${family}"`; context.textBaseline = 'alphabetic';
        // Hinting is engine behaviour, not font data: it moves glyph edges by up to a pixel at this size.
        if ('textRendering' in context) (context as any).textRendering = 'geometricPrecision';
        context.fillText(text, x, BASE);
        const data = context.getImageData(0, 0, EM, EM).data; const out: number[] = [];
        for (let i = 3; i < data.length; i += 4) out.push(data[i]!);
        return out;
      };
      // Font geometry accuracy independent of each engine's small-size anti-aliasing: draw at 8x (400 px em, integer
      // baseline 320) and box-filter to 50 px, exactly as the SVG reference is built.
      const renderSupersampled = (family: string, text: string): number[] => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = EM * SS;
        const context = canvas.getContext('2d')!;
        context.font = `${EM * SS}px "${family}"`; context.textBaseline = 'alphabetic';
        if ('textRendering' in context) (context as any).textRendering = 'geometricPrecision';
        context.fillText(text, 0, BASE * SS);
        const data = context.getImageData(0, 0, EM * SS, EM * SS).data; const out: number[] = [];
        for (let y = 0; y < EM; y++) for (let x = 0; x < EM; x++) {
          let sum = 0;
          for (let dy = 0; dy < SS; dy++) for (let dx = 0; dx < SS; dx++) sum += data[(((y * SS + dy) * EM * SS) + x * SS + dx) * 4 + 3]!;
          out.push(sum / (SS * SS));
        }
        return out;
      };
      const iou = (a: number[], b: number[]): number => { let lo = 0, hi = 0;
        for (let i = 0; i < a.length; i++) { lo += Math.min(a[i]!, b[i]!); hi += Math.max(a[i]!, b[i]!); } return hi === 0 ? 1 : lo / hi; };
      const out: Record<string, any> = { bytes: { otf: Array.from(otf), ttf: Array.from(ttf), woff2: Array.from(woff2) }, iou: {}, iouSuper: {}, status: {} };
      const faces: Array<[string, Uint8Array]> = [['Breadth OTF', otf], ['Breadth TTF', ttf], ['Breadth TTF WOFF2', woff2]];
      for (const [family, bytes] of faces) {
        const face = new FontFace(family, new Uint8Array(bytes)); await face.load(); document.fonts.add(face);
        out.status[family] = face.status;
        for (const glyph of input.glyphs) {
          const ref = reference(glyph); const text = String.fromCodePoint(glyph.codepoint);
          out.iou[`${family}/${glyph.name}`] = iou(render(family, text), ref);
          out.iouSuper[`${family}/${glyph.name}`] = iou(renderSupersampled(family, text), ref);
        }
      }
      // Extreme bearings: advance 1200 (60 px), left bearing -200 (ink starts 10 px left of the origin), drawn at x = 20.
      const wide = compiler.buildTtfFont({ family: 'Breadth Wide', unitsPerEm: 1000,
        glyphs: [{ ...input.glyphs[0], advance: 1200, lsb: -200 }] });
      const wideFace = new FontFace('Breadth Wide', new Uint8Array(wide)); await wideFace.load(); document.fonts.add(wideFace);
      const measure = document.createElement('canvas').getContext('2d')!; measure.font = `${EM}px "Breadth Wide"`;
      out.wideAdvance = measure.measureText('').width;
      const wideInk = render('Breadth Wide', '', 20);
      const expected = document.createElement('canvas'); expected.width = expected.height = EM;
      const expectedContext = expected.getContext('2d')!; expectedContext.fillRect(10, 13, 24, 24);
      const expectedData = expectedContext.getImageData(0, 0, EM, EM).data;
      out.wideIou = iou(wideInk, Array.from({ length: EM * EM }, (_, i) => expectedData[i * 4 + 3]!));
      return out;
    } finally { URL.revokeObjectURL(url); }
  }, { code: bundle.outputFiles[0]!.text, input, wasm: Array.from(wasm) });
  expect(result.bytes.otf).toEqual(Array.from(nodeOtf));
  expect(result.bytes.ttf).toEqual(Array.from(nodeTtf));
  expect(result.bytes.woff2).toEqual(Array.from(nodeWoff2Ttf));
  const table = Object.entries(result.iou).map(([k, v]) => `${k}=${(v as number).toFixed(4)}/${(result.iouSuper[k] as number).toFixed(4)}`);
  console.log(`[${info.project.name}] direct/supersampled IoU: ${table.join(' ')} wide=${result.wideIou.toFixed(4)}`);
  for (const status of Object.values(result.status)) expect(status).toBe('loaded');
  for (const [name, iou] of Object.entries(result.iouSuper)) expect(iou as number, `${name} supersampled`).toBeGreaterThanOrEqual(IOU_GATE);
  // Direct 50 px canvas text: exact for line-only glyphs everywhere; curved glyphs depend on the engine's own AA (WebKit measured 0.977).
  for (const [name, iou] of Object.entries(result.iou)) {
    expect(iou as number, `${name} direct`).toBeGreaterThanOrEqual(/\/(?:square|ring)$/.test(name) ? IOU_GATE : DIRECT_CURVE_FLOOR);
  }
  expect(result.wideAdvance).toBeCloseTo(60, 1);
  expect(result.wideIou).toBeGreaterThanOrEqual(IOU_GATE);
});

test('S-05 breadth: stable PUA renumbering and a sanitized 80-character family render identically in every engine', async ({ page }) => {
  const first = assignPuaCodepoints(new Map(), ['alpha', 'beta', 'gamma']);
  const second = assignPuaCodepoints(first, ['alpha', 'alpha2', 'beta', 'gamma']);
  const shapes: Record<string, typeof square> = { alpha: square, beta: ring as never, gamma: blob as never, alpha2: compound as never };
  const make = (map: Map<string, number>, family: string) => ({ family, unitsPerEm: 1000 as const,
    glyphs: [...map].map(([name, codepoint]) => ({ ...shapes[name]!, name, codepoint })) });
  const bundle = await build({ entryPoints: [resolve('packages/export-font/src/index.ts')], bundle: true,
    write: false, minify: true, format: 'esm', platform: 'browser', target: 'es2022' });
  await page.goto('about:blank');
  const result = await page.evaluate(async ({ code, a, b }) => {
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    try {
      const compiler = await import(url) as any;
      const out: Record<string, any> = {};
      for (const [key, spec, build] of [['a', a, 'buildOtfFont'], ['b', b, 'buildOtfFont']] as const) {
        const face = new FontFace(`Renumber ${key}`, new Uint8Array(compiler[build](spec))); await face.load(); document.fonts.add(face);
        out[key] = {};
        for (const glyph of spec.glyphs) {
          const canvas = document.createElement('canvas'); canvas.width = canvas.height = 50;
          const context = canvas.getContext('2d')!; context.font = `50px "Renumber ${key}"`; context.fillText(String.fromCodePoint(glyph.codepoint), 0, 40);
          out[key][glyph.codepoint] = Array.from(context.getImageData(0, 0, 50, 50).data).filter((_, i) => i % 4 === 3).join(',');
        }
      }
      return out;
    } finally { URL.revokeObjectURL(url); }
  }, { code: bundle.outputFiles[0]!.text, a: make(first, 'x'.repeat(80)), b: make(second, 'x'.repeat(80)) });
  // Fonts built from 3 and from 4 icons: every pre-existing codepoint draws the identical glyph (glyph ids shift, cmap does not).
  for (const [, codepoint] of first) {
    const a = (result.a[codepoint] as string).split(',').map(Number), b = (result.b[codepoint] as string).split(',').map(Number);
    let lo = 0, hi = 0; a.forEach((v, i) => { lo += Math.min(v, b[i]!); hi += Math.max(v, b[i]!); });
    expect(lo / hi, `U+${codepoint.toString(16)}`).toBe(1);
  }
  expect(second.get('alpha2')).toBe(0xe003);
});
