import { describe, expect, it } from 'vitest';
import { traceColors, toSvg, fitPalette, detectBackground, hexOf, resolveColorOptions, type ColorTraceOptions, type RgbaImage } from './index.js';
import { assertImage } from './mask.js';
import { classifyPixels, orderLayers, removeSmallRegions } from './labels.js';
import { forEachLayerMask } from './layer-masks.js';
import { bands, pictureOf } from './test-fixtures.js';

const names = (image: RgbaImage, colors: number | 'auto', keepBackground = false): string[] => fitPalette(image, colors, keepBackground).palette.map(hexOf);

describe('background detection', () => {
  it('finds a transparent page, a dominant border colour or nothing', () => {
    expect(detectBackground(bands(null))).toEqual({ kind: 'transparent' });
    expect(detectBackground(bands('#ffffff'))).toEqual({ kind: 'color', color: { r: 255, g: 255, b: 255 } });
    expect(detectBackground(bands('#fef3c7'))).toEqual({ kind: 'color', color: { r: 254, g: 243, b: 199 } });
    // A picture whose border is a gradient of different colours has no dominant colour.
    const noisy = pictureOf(['abcdefgh', 'h......a', 'g......b', 'f......c', 'e......d', 'dcbahgfe'],
      { a: '#101010', b: '#304050', c: '#506070', d: '#708090', e: '#90a0b0', f: '#b0c0d0', g: '#d0e0f0', h: '#f0f0a0', '.': '#808080' });
    expect(detectBackground(noisy)).toEqual({ kind: 'none' });
  });
});

describe('palette fitting', () => {
  it('recovers flat colours exactly and drops the page colour', () => {
    expect(names(bands('#ffffff'), 'auto')).toEqual(['#1f6feb', '#2a9d8f', '#d62839']);
    expect(names(bands(null), 3)).toEqual(['#1f6feb', '#2a9d8f', '#d62839']);
  });

  it('gives at most the number of colours asked for, and merges the closest', () => {
    const two = names(bands('#ffffff'), 2);
    expect(two).toHaveLength(2);
    expect(names(bands('#ffffff'), 8)).toHaveLength(3);
    expect(names(bands('#ffffff'), 3)).toHaveLength(3);
  });

  it('keeps the background as a colour only when asked', () => {
    expect(names(bands('#ffffff'), 8, true)).toEqual(['#1f6feb', '#2a9d8f', '#d62839', '#ffffff']);
    // Transparent pages have no colour to keep, so the option changes nothing.
    expect(names(bands(null), 8, true)).toEqual(names(bands(null), 8, false));
  });

  it('never makes a colour of a transparent pixel, and keeps an opaque white shape on a transparent page', () => {
    const logo = pictureOf(['..........', '.wwwwwwww.', '.wbbbbbbw.', '.wbbbbbbw.', '.wwwwwwww.', '..........'], { w: '#ffffff', b: '#0b3d91' });
    expect(detectBackground(logo)).toEqual({ kind: 'transparent' });
    expect(names(logo, 'auto')).toEqual(['#0b3d91', '#ffffff']);
    const result = traceColors(logo, { upscale: 1 });
    expect(result.layers.map(layer => layer.color).sort()).toEqual(['#0b3d91', '#ffffff']);
    expect(result.background).toEqual({ kind: 'transparent', dropped: true });
  });

  it('returns an empty palette for a fully transparent picture and no layers', () => {
    const empty = { width: 4, height: 4, data: new Uint8Array(64) };
    expect(fitPalette(empty, 'auto', false).palette).toEqual([]);
    const result = traceColors(empty);
    expect(result.layers).toEqual([]);
    expect(toSvg(result)).toBe('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"></svg>');
  });

  it('is not led astray by anti-aliasing blends: only the true colours are found', () => {
    // Two flat colours separated by a one-pixel blend column on every row.
    const rows: string[] = [];
    for (let y = 0; y < 16; y++) rows.push(y < 2 || y > 13 ? 'w'.repeat(16) : `w${'a'.repeat(6)}m${'b'.repeat(7)}w`);
    const picture = pictureOf(rows, { a: '#102a43', b: '#f0b429', m: '#887c36', w: '#ffffff' });
    expect(names(picture, 'auto')).toEqual(['#102a43', '#f0b429']);
    expect(names(picture, 4)).toEqual(['#102a43', '#f0b429']);
  });
});

describe('colour layers', () => {
  const sample = bands('#ffffff', 24);

  it('orders layers by area, largest at the bottom, ties by hex code', () => {
    const result = traceColors(sample, { colors: 3 });
    const areas = result.layers.map(layer => layer.area);
    expect([...areas].sort((a, b) => b - a)).toEqual(areas);
    expect(result.palette.map(entry => entry.color)).toEqual(result.layers.map(layer => layer.color));
    const tie = traceColors(pictureOf(['aabb', 'aabb'], { a: '#336699', b: '#cc6633' }), { colors: 2, upscale: 1, keepBackground: true });
    expect(tie.layers.map(layer => layer.color)).toEqual(['#336699', '#cc6633']);
  });

  it('writes one evenodd path per layer with its fill, bottom first, on the grid', () => {
    const result = traceColors(sample, { colors: 3 });
    const svg = toSvg(result, { gridSize: 24 });
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 24 24">(<path fill="#[0-9a-f]{6}" fill-rule="evenodd" d="M[^"]+Z"\/>){3}<\/svg>$/);
    const fills = [...svg.matchAll(/fill="(#[0-9a-f]{6})"/g)].map(match => match[1]);
    expect(fills).toEqual(result.layers.map(layer => layer.color));
    expect(toSvg(result, { gridSize: 16 })).toContain('viewBox="0 0 16 16"');
  });

  it('stacked: the bottom layer is the union of all the colours; cutout: layers are disjoint', () => {
    const stacked = traceColors(sample, { colors: 3, layering: 'stacked', upscale: 1 });
    const cutout = traceColors(sample, { colors: 3, layering: 'cutout', upscale: 1 });
    expect(stacked.layers).toHaveLength(3);
    expect(stacked.layers[0]!.stats.nodeCount).toBeLessThanOrEqual(cutout.layers[0]!.stats.nodeCount + 4);
    const palette = fitPalette(sample, 3, false);
    const blend = classifyPixels(sample, palette.palette, palette.dropped);
    const order = orderLayers(blend, palette.palette);
    const masks = (layering: 'stacked' | 'cutout'): Uint8Array[] => {
      const out: Uint8Array[] = [];
      forEachLayerMask({ image: sample, layers: 3, visible: [true, true, true], ranks: order.ranks, first: order.first, second: order.second, share: order.share },
        layering, 1, true, (index, mask) => { out[index] = mask.bits; });
      return out;
    };
    const flat = masks('cutout');
    for (let index = 0; index < flat[0]!.length; index++) expect(flat[0]![index]! + flat[1]![index]! + flat[2]![index]!).toBeLessThanOrEqual(1);
    const nested = masks('stacked');
    for (let index = 0; index < nested[0]!.length; index++) {
      expect(nested[0]![index]!).toBeGreaterThanOrEqual(nested[1]![index]!);
      expect(nested[1]![index]!).toBeGreaterThanOrEqual(nested[2]![index]!);
    }
  });

  it('smooth upscaled masks stay nested (stacked) and disjoint (cutout) too', () => {
    const tiny = bands('#ffffff', 16);
    const palette = fitPalette(tiny, 3, false);
    const blend = classifyPixels(tiny, palette.palette, palette.dropped);
    const order = orderLayers(blend, palette.palette);
    const source = { image: tiny, layers: 3, visible: [true, true, true], ranks: order.ranks, first: order.first, second: order.second, share: order.share };
    const run = (layering: 'stacked' | 'cutout'): Uint8Array[] => { const out: Uint8Array[] = []; forEachLayerMask(source, layering, 5, true, (index, mask) => { out[index] = mask.bits; }); return out; };
    const flat = run('cutout');
    for (let index = 0; index < flat[0]!.length; index++) expect(flat[0]![index]! + flat[1]![index]! + flat[2]![index]!).toBeLessThanOrEqual(1);
    const nested = run('stacked');
    for (let index = 0; index < nested[0]!.length; index++) {
      expect(nested[0]![index]!).toBeGreaterThanOrEqual(nested[1]![index]!);
      expect(nested[1]![index]!).toBeGreaterThanOrEqual(nested[2]![index]!);
    }
  });

  it('removes a one-pixel speck of a colour by giving it the colour around it, so no gap opens', () => {
    const rows = Array.from({ length: 12 }, () => 'aaaaaaaaaaaa').map((row, y) => (y === 6 ? 'aaaaabaaaaaa' : row));
    const picture = pictureOf(rows, { a: '#1f6feb', b: '#f4d35e' });
    const palette = [{ r: 0x1f, g: 0x6f, b: 0xeb }, { r: 0xf4, g: 0xd3, b: 0x5e }];
    const blend = classifyPixels(picture, palette, null);
    expect(blend.labels[6 * 12 + 5]).toBe(1);
    removeSmallRegions(blend, 12, 12, 2);
    expect(blend.labels[6 * 12 + 5]).toBe(0);
    expect(blend.share[6 * 12 + 5]).toBe(255);
    // A diagonal line of single pixels is one 8-connected region and stays.
    const diagonal = pictureOf(Array.from({ length: 8 }, (_, y) => [...'aaaaaaaa'].map((c, x) => (x === y ? 'b' : c)).join('')), { a: '#1f6feb', b: '#f4d35e' });
    const diagonalBlend = classifyPixels(diagonal, palette, null);
    removeSmallRegions(diagonalBlend, 8, 8, 2);
    expect(diagonalBlend.labels[3 * 8 + 3]).toBe(1);
  });

  it('classifies a blend of two colours to the larger share, even when a third colour is closer in plain distance', () => {
    const palette = [{ r: 11, g: 110, b: 79 }, { r: 244, g: 162, b: 97 }, { r: 255, g: 255, b: 255 }];
    // 50% green + 50% white is nearer to the orange swatch than to either end, but it is exactly on the green-white line.
    const picture = { width: 3, height: 1, data: Uint8Array.from([133, 183, 167, 255, 60, 128, 111, 255, 11, 110, 79, 255]) };
    const blend = classifyPixels(picture, palette, null);
    expect([blend.first[0], blend.second[0]]).toEqual([0, 2]);
    expect(blend.share[0]).toBeGreaterThan(100); expect(blend.share[0]).toBeLessThan(155);
    expect([blend.first[2], blend.share[2]]).toEqual([0, 255]);
  });

  it('excludes colours after fitting: the palette keeps them, the layers do not, and the others do not change', () => {
    const all = traceColors(sample, { colors: 3, upscale: 1 });
    const top = all.layers.at(-1)!.color;
    const less = traceColors(sample, { colors: 3, upscale: 1, exclude: [top] });
    expect(less.palette).toEqual(all.palette.map(entry => ({ ...entry, included: entry.color !== top })));
    expect(less.layers.map(layer => layer.color)).toEqual(all.layers.filter(layer => layer.color !== top).map(layer => layer.color));
    // Cutout layers do not depend on the excluded colour at all.
    const cutAll = traceColors(sample, { colors: 3, upscale: 1, layering: 'cutout' });
    const cutLess = traceColors(sample, { colors: 3, upscale: 1, layering: 'cutout', exclude: [top] });
    expect(cutLess.layers).toEqual(cutAll.layers.filter(layer => layer.color !== top));
    // In stacked mode the layers below no longer cover the excluded area.
    expect(toSvg(less)).not.toBe(toSvg(all));
    expect(traceColors(sample, { colors: 3, exclude: ['#123456'] }).layers).toHaveLength(3);
  });

  it('keepBackground adds the page colour as the bottom layer, covering the whole image', () => {
    const result = traceColors(sample, { colors: 8, keepBackground: true, upscale: 1 });
    expect(result.layers[0]!.color).toBe('#ffffff');
    expect(result.layers).toHaveLength(4);
    expect(result.background).toEqual({ kind: 'color', color: '#ffffff', dropped: false });
    expect(traceColors(sample, { colors: 8, upscale: 1 }).background).toEqual({ kind: 'color', color: '#ffffff', dropped: true });
  });

  it('is deterministic: identical bytes across repeated runs in shuffled order', () => {
    const cases: [RgbaImage, ColorTraceOptions][] = [
      [bands('#ffffff'), {}], [bands('#ffffff'), { layering: 'cutout' }], [bands(null, 16), { colors: 3 }], [bands('#fef3c7', 20), { colors: 2, keepBackground: true }],
      [bands('#ffffff', 40), { upscale: 2, colors: 'auto' }], [bands(null, 12), { upscale: 3, layering: 'cutout', resample: 'nearest' }],
    ];
    const first = cases.map(([image, options]) => toSvg(traceColors(image, options)));
    for (const index of [5, 2, 0, 4, 3, 1, 1, 0, 5]) {
      const [image, options] = cases[index]!;
      const copy = { width: image.width, height: image.height, data: Uint8Array.from(image.data) };
      expect(toSvg(traceColors(copy, { ...options }))).toBe(first[index]);
    }
    expect(new Set(first).size).toBe(first.length);
  });

  it('does not modify its input', () => {
    const image = bands('#ffffff');
    const before = Uint8Array.from(image.data);
    traceColors(image);
    expect(Uint8Array.from(image.data)).toEqual(before);
  });
});

describe('colour options', () => {
  it('defaults to auto, stacked, background dropped', () => {
    expect(resolveColorOptions()).toMatchObject({ colors: 'auto', layering: 'stacked', keepBackground: false, exclude: [], upscale: 'auto' });
  });

  it('rejects out-of-range values with stable codes', () => {
    const bad: [ColorTraceOptions, string][] = [
      [{ colors: 1 }, 'colors'], [{ colors: 9 }, 'colors'], [{ colors: 2.5 }, 'colors'], [{ colors: 'many' as never }, 'colors'],
      [{ layering: 'flat' as never }, 'layering'], [{ keepBackground: 1 as never }, 'keepBackground'],
      [{ exclude: ['red'] }, 'exclude'], [{ exclude: [5 as never] }, 'exclude'], [{ upscale: 0 }, 'upscale'], [{ minSpeckleArea: -1 }, 'minSpeckleArea'],
    ];
    for (const [options, name] of bad) expect(() => traceColors(bands(null), options), name).toThrow(`trace.option-invalid: ${name}`);
    expect(() => assertImage({ width: 2, height: 2, data: new Uint8Array(3) })).toThrow('trace.image-invalid');
    expect(() => traceColors({ width: 2, height: 2, data: new Uint8Array(3) })).toThrow('trace.image-invalid');
  });
});
