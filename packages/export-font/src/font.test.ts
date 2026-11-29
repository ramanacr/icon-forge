import { describe, expect, it } from 'vitest';
import * as fontkit from 'fontkit';
import { readFileSync } from 'node:fs';
import { assignPuaCodepoints, buildOtfFont, buildTtfFont, buildWoff2Font, cubicToQuadratics } from './index.js';

const input = { family: 'IconForge Medical', unitsPerEm: 1000 as const, glyphs: [{
  name: 'medical-plus', codepoint: 0xe000, viewBox: [0, 0, 24, 24] as [number, number, number, number],
  path: [{ start: [6, 6] as [number, number], segments: [
    { k: 'L' as const, to: [18, 6] as [number, number] },
    { k: 'L' as const, to: [18, 18] as [number, number] },
    { k: 'L' as const, to: [6, 18] as [number, number] },
  ], closed: true }],
}] };

describe('S-05 OTF/CFF font construction', () => {
  it('encodes deterministic WOFF2 from the project font and preserves glyph mapping', async () => {
    const source = readFileSync(new URL('../node_modules/woff2-encode-wasm/dist/encoder.wasm', import.meta.url));
    const first = await buildWoff2Font(input, source);
    const second = await buildWoff2Font(input, source);
    expect(first).toEqual(second);
    expect(Buffer.from(first.subarray(0, 4)).toString('ascii')).toBe('wOF2');
    const parsed = fontkit.create(Buffer.from(first));
    if ('fonts' in parsed) throw new Error('Expected a single WOFF2 font');
    expect(parsed.unitsPerEm).toBe(1000);
    expect(parsed.glyphForCodePoint(0xe000).name).toBe('medical-plus');
    expect(parsed.glyphForCodePoint(0xe000).path.commands.length).toBeGreaterThan(3);
    const original = fontkit.create(Buffer.from(buildOtfFont(input)));
    if ('fonts' in original) throw new Error('Expected a single OTF font');
    expect(parsed.glyphForCodePoint(0xe000).path.commands).toEqual(original.glyphForCodePoint(0xe000).path.commands);
  });

  it('preserves GSUB ligatures through WOFF2 encoding', async () => {
    const source = readFileSync(new URL('../node_modules/woff2-encode-wasm/dist/encoder.wasm', import.meta.url));
    const bytes = await buildWoff2Font({ ...input, ligatures: true,
      glyphs: [{ ...input.glyphs[0]!, ligature: 'plus' }] }, source);
    const parsed = fontkit.create(Buffer.from(bytes));
    if ('fonts' in parsed) throw new Error('Expected a single WOFF2 font');
    expect(parsed.layout('plus').glyphs).toHaveLength(1);
    expect(parsed.layout('plus').glyphs[0]?.id).toBe(parsed.glyphForCodePoint(0xe000).id);
  });

  it('writes deterministic CFF bytes with .notdef, space and a PUA glyph', () => {
    const first = buildOtfFont(input);
    const second = buildOtfFont(input);
    expect(first).toEqual(second);
    expect(String.fromCharCode(...first.slice(0, 4))).toBe('OTTO');
    const view = new DataView(first.buffer, first.byteOffset, first.byteLength);
    const tableCount = view.getUint16(4);
    let headOffset = -1;
    for (let index = 0; index < tableCount; index++) {
      const record = 12 + index * 16;
      if (String.fromCharCode(...first.slice(record, record + 4)) === 'head') headOffset = view.getUint32(record + 8);
    }
    expect(headOffset).toBeGreaterThan(0);
    expect(view.getBigUint64(headOffset + 20)).toBe(2_082_844_800n);
    expect(view.getBigUint64(headOffset + 28)).toBe(2_082_844_800n);
    const parsed = fontkit.create(Buffer.from(first));
    if ('fonts' in parsed) throw new Error('Expected a single OTF font');
    expect(parsed.unitsPerEm).toBe(1000);
    expect(parsed.postscriptName).toContain('IconForge');
    expect(parsed.glyphForCodePoint(0x20).id).toBe(1);
    expect(parsed.glyphForCodePoint(0xe000).id).toBe(2);
    expect(parsed.glyphForCodePoint(0xe000).path.commands.length).toBeGreaterThan(3);
  });

  it('includes input glyphs and a GSUB ligature when enabled', () => {
    const bytes = buildOtfFont({ ...input, ligatures: true,
      glyphs: [{ ...input.glyphs[0]!, ligature: 'plus' }] });
    const parsed = fontkit.create(Buffer.from(bytes));
    if ('fonts' in parsed) throw new Error('Expected a single OTF font');
    for (const character of 'plus') expect(parsed.glyphForCodePoint(character.codePointAt(0)!).id).toBeGreaterThan(0);
    const shaped = parsed.layout('plus');
    expect(shaped.glyphs).toHaveLength(1);
    expect(shaped.glyphs[0]?.id).toBe(parsed.glyphForCodePoint(0xe000).id);
  });

  it('preserves explicit PUA mappings across insertion order and empty glyphs', () => {
    const empty = { name: 'empty', codepoint: 0xe001, viewBox: [0, 0, 24, 24] as [number, number, number, number],
      path: [] };
    const a = buildOtfFont({ ...input, glyphs: [input.glyphs[0]!, empty] });
    const b = buildOtfFont({ ...input, glyphs: [empty, input.glyphs[0]!] });
    expect(a).toEqual(b);
    const parsed = fontkit.create(Buffer.from(a));
    if ('fonts' in parsed) throw new Error('Expected a single OTF font');
    expect(parsed.glyphForCodePoint(0xe000).name).toBe('medical-plus');
    expect(parsed.glyphForCodePoint(0xe001).name).toBe('empty');
    expect(parsed.glyphForCodePoint(0xe001).path.commands).toHaveLength(0);
    const original = fontkit.create(Buffer.from(buildOtfFont(input)));
    if ('fonts' in original) throw new Error('Expected a single OTF font');
    expect(original.glyphForCodePoint(0xe000).name).toBe(parsed.glyphForCodePoint(0xe000).name);
  });

  it('rejects duplicate codepoints and sanitizes the family name', () => {
    expect(() => buildOtfFont({ ...input, glyphs: [input.glyphs[0]!,
      { ...input.glyphs[0]!, name: 'other', codepoint: 0xe000 }] })).toThrow('font.glyph.invalid');
    expect(() => buildOtfFont({ ...input, family: '!!!' })).toThrow('font.input.invalid');
    const parsed = fontkit.create(Buffer.from(buildOtfFont({ ...input, family: 'Medical!? Icons' })));
    if ('fonts' in parsed) throw new Error('Expected a single OTF font');
    expect(parsed.familyName).toBe('Medical Icons');
  });

  it('writes explicit advances and bearings that agree with outline bounds', () => {
    const bytes = buildOtfFont({ ...input, glyphs: [{ ...input.glyphs[0]!, advance: 1200, lsb: -200 }] });
    const parsed = fontkit.create(Buffer.from(bytes));
    if ('fonts' in parsed) throw new Error('Expected a single OTF font');
    const glyph = parsed.glyphForCodePoint(0xe000);
    expect(glyph.advanceWidth).toBe(1200);
    expect(glyph.bbox.minX).toBeCloseTo(-200, 2);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let hmtxOffset = -1;
    for (let index = 0; index < view.getUint16(4); index++) {
      const record = 12 + index * 16;
      if (String.fromCharCode(...bytes.slice(record, record + 4)) === 'hmtx') hmtxOffset = view.getUint32(record + 8);
    }
    expect(hmtxOffset).toBeGreaterThan(0);
    expect(view.getInt16(hmtxOffset + glyph.id * 4 + 2)).toBe(-200);
    expect(() => buildOtfFont({ ...input, glyphs: [{ ...input.glyphs[0]!, advance: 70_000 }] }))
      .toThrow('font.metrics.invalid');
  });
});

type Box = [number, number, number, number];
const dist2 = (x: number, y: number): number => x * x + y * y;
const square = (a: number, b: number, name = 's', codepoint = 0xe000, extra: object = {}) => ({
  name, codepoint, viewBox: [0, 0, 24, 24] as Box, ...extra,
  path: [{ start: [a, a] as [number, number], segments: [
    { k: 'L' as const, to: [b, a] as [number, number] }, { k: 'L' as const, to: [b, b] as [number, number] },
    { k: 'L' as const, to: [a, b] as [number, number] }], closed: true }],
});
function parseOne(bytes: Uint8Array) {
  const parsed = fontkit.create(Buffer.from(bytes));
  if ('fonts' in parsed) throw new Error('Expected a single font');
  return parsed;
}
function tables(bytes: Uint8Array): Record<string, [number, number]> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: Record<string, [number, number]> = {};
  for (let i = 0; i < view.getUint16(4); i++) {
    const r = 12 + i * 16;
    out[String.fromCharCode(...bytes.slice(r, r + 4))] = [view.getUint32(r + 8), view.getUint32(r + 12)];
  }
  return out;
}

describe('S-05 breadth: metrics, compounds, numbering, names', () => {
  it('handles extreme bearings and advances at the sfnt limits and rejects values beyond them', () => {
    for (const [advance, lsb] of [[32767, 32267], [1, -32768], [1000, 0], [30000, -30000]] as const) {
      const bytes = buildOtfFont({ ...input, glyphs: [square(6, 18, 's', 0xe000, { advance, lsb })] });
      const glyph = parseOne(bytes).glyphForCodePoint(0xe000);
      expect(glyph.advanceWidth).toBe(advance);
      expect(glyph.bbox.minX).toBeCloseTo(lsb, 2);
      expect(glyph.bbox.maxX - glyph.bbox.minX).toBeCloseTo(500, 2);
    }
    for (const bad of [{ advance: 0 }, { advance: 32768 }, { advance: 65535 }, { lsb: 32768 }, { lsb: -32769 }, { lsb: 32767 } /* 500-unit glyph would end at 33267 */, { advance: Number.NaN }, { lsb: Infinity }]) {
      expect(() => buildOtfFont({ ...input, glyphs: [square(6, 18, 's', 0xe000, bad)] })).toThrow('font.metrics.invalid');
    }
  });

  it('keeps a compound glyph with disjoint contours, curves and a hole', () => {
    const compound = { name: 'compound', codepoint: 0xe010, viewBox: [0, 0, 24, 24] as Box, path: [
      { start: [1, 1] as [number, number], segments: [{ k: 'L' as const, to: [11, 1] as [number, number] },
        { k: 'Q' as const, c: [11, 11] as [number, number], to: [1, 11] as [number, number] }], closed: true },
      { start: [13, 13] as [number, number], segments: [{ k: 'C' as const, c1: [23, 13] as [number, number],
        c2: [23, 23] as [number, number], to: [13, 23] as [number, number] }], closed: true },
      { start: [14, 14] as [number, number], segments: [{ k: 'L' as const, to: [14, 20] as [number, number] },
        { k: 'L' as const, to: [18, 20] as [number, number] }], closed: true },
    ] };
    const glyph = parseOne(buildOtfFont({ ...input, glyphs: [compound] })).glyphForCodePoint(0xe010);
    expect(glyph.path.commands.filter(c => c.command === 'moveTo')).toHaveLength(3);
    expect(glyph.path.commands.filter(c => c.command === 'closePath')).toHaveLength(3);
    const ttf = parseOne(buildTtfFont({ ...input, glyphs: [compound] })).glyphForCodePoint(0xe010);
    expect(ttf.path.commands.filter(c => c.command === 'moveTo')).toHaveLength(3);
  });

  it('keeps existing PUA assignments stable when icons are added and the font cmap follows', () => {
    const first = assignPuaCodepoints(new Map(), ['b', 'a', 'c']);
    expect([...first]).toEqual([['a', 0xe000], ['b', 0xe001], ['c', 0xe002]]);
    const second = assignPuaCodepoints(first, ['a', 'aa', 'b', 'c', 'a0']);
    for (const [name, cp] of first) expect(second.get(name)).toBe(cp);
    expect(second.get('a0')).toBe(0xe003);
    expect(second.get('aa')).toBe(0xe004);
    const withGap = assignPuaCodepoints(new Map([['x', 0xe000], ['z', 0xe002]]), ['y']);
    expect(withGap.get('y')).toBe(0xe001);
    expect(() => assignPuaCodepoints(new Map([['x', 0xe000], ['y', 0xe000]]), [])).toThrow('font.glyph.invalid');
    expect(() => assignPuaCodepoints(new Map(), ['n'], 0xf8ff - 0)).not.toThrow();
    expect(() => assignPuaCodepoints(new Map([['a', 0xf8ff]]), ['b'], 0xf8ff)).toThrow('font.codepoints.exhausted');
    const build = (map: Map<string, number>) => buildOtfFont({ ...input, glyphs: [...map].map(([name, cp]) => square(6, 18, name, cp)) });
    const before = parseOne(build(first)); const after = parseOne(build(second));
    for (const [name, cp] of first) {
      expect(before.glyphForCodePoint(cp).name).toBe(name);
      expect(after.glyphForCodePoint(cp).name).toBe(name);
    }
  });

  it('sanitizes long, empty, non-ASCII and punctuation-heavy family names to a valid name table', () => {
    const long = 'A'.repeat(80);
    const cases: Array<[string, string]> = [[long, 'A'.repeat(31)], ['  Icons   Pro  ', 'Icons   Pro'], ['Ünïcödé Icons', 'ncd Icons'],
      ['a/b\\c:d*e?"f<g>h|i', 'abcdefghi'], ['日本語 Icons', 'Icons'], ['Icons\u0000\n\tSet', 'IconsSet']];
    for (const [family, expected] of cases) {
      const font = parseOne(buildOtfFont({ ...input, family }));
      expect(font.familyName).toBe(expected);
      expect(font.familyName!.length).toBeLessThanOrEqual(31);
      expect(font.postscriptName).toMatch(/^[\x21-\x7e]{1,63}$/);
      expect(font.postscriptName).not.toMatch(/[ \[\](){}<>/%]/);
    }
    for (const family of ['', '   ', '日本語', '!!!']) expect(() => buildOtfFont({ ...input, family })).toThrow('font.input.invalid');
    for (const name of ['', '1icon', 'has space', 'a'.repeat(0) + 'é']) {
      expect(() => buildOtfFont({ ...input, glyphs: [square(6, 18, name)] })).toThrow('font.glyph.invalid');
    }
    for (const codepoint of [0x41, 0xdfff, 0xe000 - 1, 0x110000, 1.5]) {
      expect(() => buildOtfFont({ ...input, glyphs: [square(6, 18, 'ok', codepoint)] })).toThrow('font.glyph.invalid');
    }
  });
});

describe('S-05 TTF (glyf) via cu2qu', () => {
  const curved = {
    name: 'blob', codepoint: 0xe000, viewBox: [0, 0, 24, 24] as Box, path: [
      { start: [12, 2] as [number, number], segments: [
        { k: 'C' as const, c1: [20, 2] as [number, number], c2: [22, 8] as [number, number], to: [22, 12] as [number, number] },
        { k: 'C' as const, c1: [22, 22] as [number, number], c2: [14, 22] as [number, number], to: [12, 22] as [number, number] },
        { k: 'Q' as const, c: [2, 22] as [number, number], to: [2, 12] as [number, number] },
        { k: 'C' as const, c1: [2, 6] as [number, number], c2: [6, 2] as [number, number], to: [12, 2] as [number, number] },
      ], closed: true },
      { start: [9, 9] as [number, number], segments: [{ k: 'L' as const, to: [9, 15] as [number, number] },
        { k: 'C' as const, c1: [11, 17] as [number, number], c2: [14, 17] as [number, number], to: [15, 15] as [number, number] },
        { k: 'L' as const, to: [15, 9] as [number, number] }], closed: true },
    ],
  };

  it('bounds cubic to quadratic deviation by tolerance on adversarial cubics', () => {
    const cubics: Array<[[number, number], [number, number], [number, number], [number, number]]> = [
      [[0, 0], [1000, 0], [1000, 1000], [0, 1000]], [[0, 0], [1000, 1000], [0, 1000], [1000, 0]],
      [[0, 0], [600, 800], [-500, 800], [200, 0]], [[0, 0], [0, 0], [500, 500], [500, 500]], [[0, 0], [300, 0], [700, 0], [1000, 0]],
    ];
    for (const [p0, p1, p2, p3] of cubics) {
      const segments = cubicToQuadratics(p0, p1, p2, p3, 0.25);
      expect(segments.at(-1)!.to).toEqual(p3);
      let start = p0; let worst = 0;
      const index = segments.length;
      for (const [k, q] of segments.entries()) {
        for (let step = 0; step <= 16; step++) {
          const s = step / 16; const w = 1 - s;
          const point = [w * w * start[0] + 2 * w * s * q.c[0] + s * s * q.to[0], w * w * start[1] + 2 * w * s * q.c[1] + s * s * q.to[1]];
          let best = Infinity; // distance to the original cubic, densely sampled
          for (let t = 0; t <= 40000; t++) {
            const u = 1 - t / 40000; const v = t / 40000;
            const x = u * u * u * p0[0] + 3 * u * u * v * p1[0] + 3 * u * v * v * p2[0] + v * v * v * p3[0];
            const y = u * u * u * p0[1] + 3 * u * u * v * p1[1] + 3 * u * v * v * p2[1] + v * v * v * p3[1];
            best = Math.min(best, Math.sqrt(dist2(point[0]! - x, point[1]! - y)));
          }
          worst = Math.max(worst, best);
        }
        start = q.to; void k;
      }
      expect(worst, `${segments.length}/${index} pieces`).toBeLessThanOrEqual(0.25 + 1e-6);
    }
    expect(() => cubicToQuadratics([0, 0], [1, 1], [2, 2], [3, 3], 0)).toThrow('font.cu2qu.tolerance');
    expect(() => cubicToQuadratics([0, 0], [1000, 0], [1000, 1000], [0, 1000], 1e-9, 4)).toThrow('font.cu2qu.no-fit');
  });

  it('writes a parseable deterministic glyf font that is not CFF and keeps cmap, GSUB and metrics', () => {
    const glyphs = [{ ...curved, ligature: 'blob', advance: 1100, lsb: 40 }, square(6, 18, 'sq', 0xe001)];
    const options = { ...input, ligatures: true, glyphs };
    const a = buildTtfFont(options); const b = buildTtfFont(options);
    expect(a).toEqual(b);
    expect(new DataView(a.buffer, a.byteOffset).getUint32(0)).toBe(0x00010000);
    const t = tables(a);
    expect(Object.keys(t)).toEqual(expect.arrayContaining(['glyf', 'loca', 'maxp', 'head', 'hhea', 'hmtx', 'cmap', 'GSUB']));
    expect(Object.keys(t)).not.toContain('CFF ');
    for (const [offset] of Object.values(t)) expect(offset % 4).toBe(0);
    const font = parseOne(a);
    expect(font.unitsPerEm).toBe(1000);
    const glyph = font.glyphForCodePoint(0xe000);
    expect(glyph.advanceWidth).toBe(1100);
    expect(font.glyphForCodePoint(0xe001).advanceWidth).toBe(1000);
    expect(font.glyphForCodePoint(0x20).path.commands).toHaveLength(0);
    expect(font.layout('blob').glyphs).toHaveLength(1);
    expect(font.layout('blob').glyphs[0]!.id).toBe(glyph.id);
    // The CFF font differs from the TTF only in outline flavour: same glyph set and cmap.
    const cff = parseOne(buildOtfFont(options));
    expect(font.numGlyphs).toBe(cff.numGlyphs);
    expect(font.characterSet).toEqual(cff.characterSet);
  });

  it('keeps the TrueType outline within unitsPerEm/1000 of the CFF outline after integer rounding', () => {
    for (const unitsPerEm of [1000, 1024, 2048] as const) {
      const options = { ...input, unitsPerEm, glyphs: [curved] };
      const cff = parseOne(buildOtfFont(options)).glyphForCodePoint(0xe000);
      const ttf = parseOne(buildTtfFont(options)).glyphForCodePoint(0xe000);
      const sample = (commands: typeof cff.path.commands): Array<[number, number]> => {
        const points: Array<[number, number]> = []; let cur: [number, number] = [0, 0]; let first: [number, number] = [0, 0];
        for (const c of commands) {
          const a = c.args as number[];
          if (c.command === 'moveTo' || c.command === 'lineTo') { const next: [number, number] = [a[0]!, a[1]!];
            if (c.command === 'lineTo') for (let i = 1; i <= 20; i++) points.push([cur[0] + (next[0] - cur[0]) * i / 20, cur[1] + (next[1] - cur[1]) * i / 20]);
            cur = next; if (c.command === 'moveTo') { first = cur; points.push(cur); }
          } else if (c.command === 'closePath') {
            for (let i = 1; i <= 20; i++) points.push([cur[0] + (first[0] - cur[0]) * i / 20, cur[1] + (first[1] - cur[1]) * i / 20]);
            cur = first;
          } else if (c.command === 'bezierCurveTo') {
            for (let i = 1; i <= 200; i++) { const t = i / 200, u = 1 - t;
              points.push([u * u * u * cur[0] + 3 * u * u * t * a[0]! + 3 * u * t * t * a[2]! + t * t * t * a[4]!,
                u * u * u * cur[1] + 3 * u * u * t * a[1]! + 3 * u * t * t * a[3]! + t * t * t * a[5]!]); }
            cur = [a[4]!, a[5]!];
          } else if (c.command === 'quadraticCurveTo') {
            for (let i = 1; i <= 200; i++) { const t = i / 200, u = 1 - t;
              points.push([u * u * cur[0] + 2 * u * t * a[0]! + t * t * a[2]!, u * u * cur[1] + 2 * u * t * a[1]! + t * t * a[3]!]); }
            cur = [a[2]!, a[3]!];
          }
        }
        return points;
      };
      // Reference: the unrounded source geometry mapped into font units (CFF read-back is itself integer-rounded).
      const ascender = Math.round(unitsPerEm * 0.8);
      const map = ([x, y]: [number, number]): [number, number] => [x * unitsPerEm / 24, ascender - y * unitsPerEm / 24];
      const design: Array<[number, number]> = [];
      for (const contour of curved.path) {
        let cur = map(contour.start); design.push(cur);
        const edges = [...contour.segments.map(seg => ({ ...seg, to: map(seg.to) })), { k: 'L' as const, to: cur }];
        for (const seg of edges) {
          const steps = seg.k === 'L' ? 20 : 500;
          for (let i = 1; i <= steps; i++) {
            const t = i / steps, u = 1 - t;
            if (seg.k === 'L') design.push([cur[0] + (seg.to[0] - cur[0]) * t, cur[1] + (seg.to[1] - cur[1]) * t]);
            else if (seg.k === 'Q') { const c = map(seg.c); design.push([u * u * cur[0] + 2 * u * t * c[0] + t * t * seg.to[0], u * u * cur[1] + 2 * u * t * c[1] + t * t * seg.to[1]]); }
            else { const c1 = map(seg.c1), c2 = map(seg.c2);
              design.push([u * u * u * cur[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * seg.to[0],
                u * u * u * cur[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * seg.to[1]]); }
          }
          cur = seg.to;
        }
      }
      void cff;
      const reference = design; const candidate = sample(ttf.path.commands);
      const toSegment = (p: [number, number], a: [number, number], b: [number, number]): number => {
        const dx = b[0] - a[0], dy = b[1] - a[1], len = dx * dx + dy * dy;
        const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len));
        return Math.sqrt(dist2(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
      };
      const distance = (from: Array<[number, number]>, to: Array<[number, number]>) => Math.max(...from.map(p => {
        let best = Infinity;
        for (let i = 0; i < to.length - 1; i++) best = Math.min(best, toSegment(p, to[i]!, to[i + 1]!));
        return best;
      }));
      const deviation = Math.max(distance(reference, candidate), distance(candidate, reference));
      // Sampling resolution contributes ~0.1 units; the gate is unitsPerEm/1000 plus that sampling slack.
      console.log(`cu2qu deviation upem ${unitsPerEm}: ${deviation.toFixed(3)}`);
      expect(deviation, `upem ${unitsPerEm}`).toBeLessThanOrEqual(unitsPerEm / 1000 + 0.1);
      expect(ttf.path.commands.some(c => c.command === 'quadraticCurveTo')).toBe(true);
      expect(ttf.path.commands.some(c => c.command === 'bezierCurveTo')).toBe(false);
    }
  }, 60_000);

  it('encodes TrueType WOFF2 and writes hhea/maxp/hmtx consistently with glyph bounds', async () => {
    const source = readFileSync(new URL('../node_modules/woff2-encode-wasm/dist/encoder.wasm', import.meta.url));
    const woff = await buildWoff2Font({ ...input, glyphs: [curved, square(6, 18, 'sq', 0xe001)] }, source, 'glyf');
    expect(Buffer.from(woff.subarray(0, 4)).toString('ascii')).toBe('wOF2');
    expect(Buffer.from(woff.subarray(4, 8)).toString('hex')).toBe('00010000');
    const parsed = parseOne(woff);
    expect(parsed.glyphForCodePoint(0xe001).bbox.minX).toBe(250);
    const bytes = buildTtfFont({ ...input, glyphs: [curved] });
    const view = new DataView(bytes.buffer, bytes.byteOffset); const t = tables(bytes);
    const glyphCount = view.getUint16(t.maxp![0] + 4);
    expect(glyphCount).toBe(3);
    expect(t.hmtx![1]).toBe(glyphCount * 4);
    expect(view.getUint32(t.loca![0] + glyphCount * 4)).toBe(t.glyf![1]);
    const font = parseOne(bytes); const glyph = font.glyphForCodePoint(0xe000);
    expect(view.getInt16(t.hmtx![0] + glyph.id * 4 + 2)).toBe(Math.round(glyph.bbox.minX));
  });
});
