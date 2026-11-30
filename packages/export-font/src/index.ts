import * as opentype from 'opentype.js';
import { quantize } from '@iconforge/project-model';

export interface FilledFontGlyph {
  name: string;
  codepoint: number;
  ligature?: string;
  advance?: number;
  lsb?: number;
  viewBox: [number, number, number, number];
  path: Array<{ start: [number, number]; segments: Array<
    | { k: 'L'; to: [number, number] }
    | { k: 'Q'; c: [number, number]; to: [number, number] }
    | { k: 'C'; c1: [number, number]; c2: [number, number]; to: [number, number] }
  >; closed: boolean }>;
}

export interface OtfFontInput {
  family: string;
  unitsPerEm: 1000 | 1024 | 2048;
  ligatures?: boolean;
  /**
   * Font units below the baseline where the bottom of each glyph viewBox lands (negative). Defaults to
   * `-0.2 × unitsPerEm` (S-05/S-08 fixtures); the font profile compiler passes CE's `−round(0.125 × unitsPerEm)`.
   */
  descender?: number;
  glyphs: FilledFontGlyph[];
}

/** SHA-256 of the pinned `woff2-encode-wasm@0.1.1` `encoder.wasm` (S-08); the font compiler refuses any other module. */
export const WOFF2_WASM_SHA256 = '749b5bd6a56b4e81e83de68470e7b60c2e535ad865cd21c4e22cef4f43f674c9';

const FIXED_MAC_TIMESTAMP = 2_082_844_800n;

function checksum(bytes: Uint8Array, start: number, length: number): number {
  let total = 0;
  for (let index = 0; index < length; index += 4) {
    const word = ((bytes[start + index] ?? 0) << 24) | ((bytes[start + index + 1] ?? 0) << 16)
      | ((bytes[start + index + 2] ?? 0) << 8) | (bytes[start + index + 3] ?? 0);
    total = (total + (word >>> 0)) >>> 0;
  }
  return total;
}

function fixTimestamps(bytes: Uint8Array): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(4);
  let record = -1;
  for (let index = 0; index < count; index++) {
    const offset = 12 + index * 16;
    if (String.fromCharCode(...bytes.slice(offset, offset + 4)) === 'head') { record = offset; break; }
  }
  if (record < 0) throw new TypeError('font.head.missing');
  const headOffset = view.getUint32(record + 8);
  const headLength = view.getUint32(record + 12);
  if (headOffset + headLength > bytes.length || headLength < 36) throw new TypeError('font.head.invalid');
  view.setUint32(headOffset + 8, 0);
  view.setBigUint64(headOffset + 20, FIXED_MAC_TIMESTAMP);
  view.setBigUint64(headOffset + 28, FIXED_MAC_TIMESTAMP);
  view.setUint32(record + 4, checksum(bytes, headOffset, headLength));
  view.setUint32(headOffset + 8, (0xB1B0AFBA - checksum(bytes, 0, bytes.length)) >>> 0);
}

interface FontModel { font: opentype.Font; glyphs: opentype.Glyph[] }

function buildFontModel(input: OtfFontInput): FontModel {
  const family = input.family.replace(/[^A-Za-z0-9 ]/g, '').trim().slice(0, 31);
  if (!family || input.glyphs.length === 0) throw new TypeError('font.input.invalid');
  if (input.descender !== undefined && (!Number.isInteger(input.descender) || input.descender > 0
    || input.descender <= -input.unitsPerEm)) throw new TypeError('font.metrics.invalid');
  const ascender = input.descender === undefined ? quantize(input.unitsPerEm * 0.8, 0) : input.unitsPerEm + input.descender;
  const seenCodepoints = new Set<number>();
  const seenNames = new Set<string>();
  const glyphs: opentype.Glyph[] = [];
  const missing = new opentype.Path();
  missing.moveTo(0, 0); missing.lineTo(input.unitsPerEm, 0);
  missing.lineTo(input.unitsPerEm, ascender); missing.lineTo(0, ascender); missing.closePath();
  glyphs.push(new opentype.Glyph({ name: '.notdef', advanceWidth: input.unitsPerEm, path: missing }));
  glyphs.push(new opentype.Glyph({ name: 'space', unicode: 32, advanceWidth: input.unitsPerEm, path: new opentype.Path() }));
  const inputGlyphIds = new Map<number, number>([[32, 1]]);
  if (input.ligatures) {
    const inputCodepoints = new Set<number>();
    for (const glyph of input.glyphs) {
      if (glyph.ligature !== undefined) {
        if (!/^[A-Za-z0-9_-]{2,64}$/.test(glyph.ligature)) throw new TypeError('font.ligature.invalid');
        for (const character of glyph.ligature) inputCodepoints.add(character.codePointAt(0)!);
      }
    }
    for (const codepoint of [...inputCodepoints].sort((a, b) => a - b)) {
      if (codepoint === 32) continue;
      inputGlyphIds.set(codepoint, glyphs.length);
      glyphs.push(new opentype.Glyph({ name: `uni${codepoint.toString(16).toUpperCase().padStart(4, '0')}`,
        unicode: codepoint, advanceWidth: 0, path: new opentype.Path() }));
    }
  }
  const iconGlyphIds = new Map<string, number>();
  for (const glyph of [...input.glyphs].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (!Number.isInteger(glyph.codepoint) || glyph.codepoint < 0xe000 || glyph.codepoint > 0x10fffd
      || seenCodepoints.has(glyph.codepoint) || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(glyph.name) || seenNames.has(glyph.name)) {
      throw new TypeError('font.glyph.invalid');
    }
    seenCodepoints.add(glyph.codepoint); seenNames.add(glyph.name);
    const [vx, vy, vw, vh] = glyph.viewBox;
    if (vw <= 0 || vh <= 0) throw new TypeError('font.viewBox.invalid');
    const point = ([x, y]: [number, number]): [number, number] => [
      quantize(((x - vx) * input.unitsPerEm) / vw),
      quantize(ascender - ((y - vy) * input.unitsPerEm) / vh),
    ];
    const path = new opentype.Path();
    for (const subpath of glyph.path) {
      if (!subpath.closed || subpath.segments.length === 0) throw new TypeError('font.open-path');
      const [startX, startY] = point(subpath.start);
      path.moveTo(startX, startY);
      let current = [startX, startY] as [number, number];
      for (const segment of subpath.segments) {
        const to = point(segment.to);
        if (segment.k === 'L') path.lineTo(...to);
        else if (segment.k === 'C') path.bezierCurveTo(...point(segment.c1), ...point(segment.c2), ...to);
        else {
          const control = point(segment.c);
          path.bezierCurveTo(quantize(current[0] + (2 / 3) * (control[0] - current[0])),
            quantize(current[1] + (2 / 3) * (control[1] - current[1])),
            quantize(to[0] + (2 / 3) * (control[0] - to[0])), quantize(to[1] + (2 / 3) * (control[1] - to[1])), ...to);
        }
        current = to;
      }
      path.closePath();
    }
    if ((glyph.advance !== undefined && !Number.isFinite(glyph.advance))
      || (glyph.lsb !== undefined && !Number.isFinite(glyph.lsb))) throw new TypeError('font.metrics.invalid');
    const advance = glyph.advance === undefined ? input.unitsPerEm : quantize(glyph.advance, 0);
    const lsb = glyph.lsb === undefined
      ? path.commands.length === 0 ? 0 : quantize(path.getBoundingBox().x1, 0)
      : quantize(glyph.lsb, 0);
    if (advance <= 0 || advance > 32767 || lsb < -32768 || lsb > 32767) throw new TypeError('font.metrics.invalid');
    if (glyph.lsb !== undefined && path.commands.length > 0) {
      const shift = lsb - path.getBoundingBox().x1;
      for (const command of path.commands) {
        if ('x' in command) command.x = quantize(command.x + shift);
        if ('x1' in command) command.x1 = quantize(command.x1 + shift);
        if ('x2' in command) command.x2 = quantize(command.x2 + shift);
      }
    }
    if (path.commands.length > 0) {
      // Glyph coordinates are 16-bit in glyf and in CFF charstring operands; reject anything that would wrap.
      const box = path.getBoundingBox();
      if (box.x1 < -32768 || box.x2 > 32767 || box.y1 < -32768 || box.y2 > 32767) throw new TypeError('font.metrics.invalid');
    }
    iconGlyphIds.set(glyph.name, glyphs.length);
    const compiled = new opentype.Glyph({ name: glyph.name, unicode: glyph.codepoint,
      advanceWidth: advance, path });
    // opentype.js 1.3.4 declares this constructor option but does not bind it.
    compiled.leftSideBearing = lsb;
    glyphs.push(compiled);
  }
  const font = new opentype.Font({ familyName: family, styleName: 'Regular', unitsPerEm: input.unitsPerEm,
    ascender, descender: ascender - input.unitsPerEm, glyphs, createdTimestamp: 1 });
  if (input.ligatures) {
    const substitution = font.substitution as unknown as { addLigature(feature: string, ligature: { sub: number[]; by: number }, script?: string): void };
    for (const glyph of input.glyphs) {
      if (!glyph.ligature) continue;
      const sub = [...glyph.ligature].map(character => inputGlyphIds.get(character.codePointAt(0)!)!);
      substitution.addLigature('liga', { sub, by: iconGlyphIds.get(glyph.name)! });
      substitution.addLigature('liga', { sub, by: iconGlyphIds.get(glyph.name)! }, 'latn');
    }
  }
  return { font, glyphs };
}

/** Build a deterministic CFF-flavoured OpenType font from filled canonical outlines. */
export function buildOtfFont(input: OtfFontInput): Uint8Array {
  const bytes = new Uint8Array(buildFontModel(input).font.toArrayBuffer());
  fixTimestamps(bytes);
  return bytes;
}

/** Pinned WOFF2 encoder bytes (or a compiled module) as the ports pass them. */
export type WasmSource = WebAssembly.Module | BufferSource;

interface Woff2Exports {
  memory: WebAssembly.Memory; _initialize(): void;
  woff2_alloc(size: number): number; woff2_free(pointer: number): void; woff2_encode(pointer: number, size: number): number;
  woff2_result_ptr(): number; woff2_result_size(): number; woff2_result_free(): void;
}

const compiledEncoders = new WeakMap<object, Promise<WebAssembly.Module>>();
const WOFF2_IMPORTS: WebAssembly.Imports = {
  env: { emscripten_notify_memory_growth(): void { /* memory.buffer is re-read after every call */ } },
  wasi_snapshot_preview1: { proc_exit(code: number): never { throw new Error(`woff2 wasm called proc_exit(${code})`); } },
};

/**
 * One WOFF2 encode on a fresh instance of the pinned encoder. `woff2-encode-wasm` keeps a process-wide instance whose heap
 * state leaks between calls (its output for a given font depended on which fonts it had encoded before), so a build was only
 * reproducible if the same builds ran in the same order. Compiling once and instantiating per encode makes the bytes a pure
 * function of the input font.
 */
async function encodeOnFreshInstance(sfnt: Uint8Array, source: WasmSource): Promise<Uint8Array> {
  if (!(sfnt instanceof Uint8Array) || sfnt.length === 0) throw new Error('font.woff2.input-empty');
  let module: WebAssembly.Module;
  if (source instanceof WebAssembly.Module) module = source;
  else {
    const key = (ArrayBuffer.isView(source) ? source.buffer : source) as object;
    let compiling = compiledEncoders.get(key);
    if (!compiling) { compiling = WebAssembly.compile(source); compiledEncoders.set(key, compiling); }
    module = await compiling;
  }
  const instance = await WebAssembly.instantiate(module, WOFF2_IMPORTS);
  const exports = instance.exports as unknown as Woff2Exports;
  exports._initialize();
  const input = exports.woff2_alloc(sfnt.length);
  if (input === 0) throw new Error('font.woff2.alloc-failed');
  new Uint8Array(exports.memory.buffer, input, sfnt.length).set(sfnt);
  const code = exports.woff2_encode(input, sfnt.length);
  try {
    if (code !== 0) throw new Error(`font.woff2.encode-failed: code ${code}`);
    const result = new Uint8Array(exports.memory.buffer, exports.woff2_result_ptr(), exports.woff2_result_size()).slice();
    if (result.length < 4 || new DataView(result.buffer).getUint32(0) !== 0x774f4632) throw new Error('font.woff2.signature');
    return result;
  } finally {
    if (code === 0) exports.woff2_result_free();
    exports.woff2_free(input);
  }
}

/** Encode the deterministic font as WOFF2 using a caller-provided WASM asset (CFF unless `flavour` is `glyf`). */
export async function buildWoff2Font(input: OtfFontInput, wasmSource: WasmSource, flavour: 'cff' | 'glyf' = 'cff'): Promise<Uint8Array> {
  return encodeOnFreshInstance(flavour === 'glyf' ? buildTtfFont(input) : buildOtfFont(input), wasmSource);
}

/** Encode existing SFNT bytes (OTF or TTF) as WOFF2 with the pinned encoder WASM. */
export async function encodeWoff2(sfnt: Uint8Array, wasmSource: WasmSource): Promise<Uint8Array> {
  return encodeOnFreshInstance(sfnt, wasmSource);
}

/**
 * Target validation (CE "validate target"): re-parse SFNT bytes and require every expected codepoint to map to its
 * own non-`.notdef` glyph and the glyph count to match; WOFF2 is checked by signature, flavour and declared length.
 * Throws `font.verify.*` on any mismatch.
 */
export function verifyFontBytes(bytes: Uint8Array, format: 'otf' | 'ttf' | 'woff2', codepoints: readonly number[], glyphCount: number): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (format === 'woff2') {
    if (bytes.length < 48 || view.getUint32(0) !== 0x774f4632 || view.getUint32(4) !== 0x4f54544f || view.getUint32(8) !== bytes.length) {
      throw new TypeError('font.verify.woff2');
    }
    return;
  }
  if (view.getUint32(0) !== (format === 'otf' ? 0x4f54544f : 0x00010000)) throw new TypeError(`font.verify.${format}-signature`);
  const parsed = opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  if (parsed.numGlyphs !== glyphCount) throw new TypeError(`font.verify.${format}-glyph-count`);
  const map = (parsed.tables as { cmap?: { glyphIndexMap?: Record<number, number> } }).cmap?.glyphIndexMap ?? {};
  const seen = new Set<number>();
  for (const codepoint of codepoints) {
    const index = map[codepoint];
    if (!index || seen.has(index)) throw new TypeError(`font.verify.${format}-cmap`);
    seen.add(index);
  }
}

export type Point = [number, number];
export interface QuadraticSegment { c: Point; to: Point }

/** Evaluate a cubic Bezier at t (Horner-free Bernstein form; only +,-,* so results are deterministic). */
function cubicAt(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t; const a = u * u * u; const b = 3 * u * u * t; const c = 3 * u * t * t; const d = t * t * t;
  return [a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]];
}

/**
 * cu2qu-style cubic to quadratic conversion. The cubic is split into n equal-parameter pieces; each piece becomes one
 * quadratic with control (3(c1+c2) - (p0+p3)) / 4. The smallest n whose same-parameter deviation is within
 * `tolerance` (font units) wins. Same-parameter distance is an upper bound of the true (Hausdorff) distance.
 */
export function cubicToQuadratics(p0: Point, p1: Point, p2: Point, p3: Point, tolerance: number, maxPieces = 64): QuadraticSegment[] {
  if (!(tolerance > 0)) throw new RangeError('font.cu2qu.tolerance');
  for (let pieces = 1; pieces <= maxPieces; pieces++) {
    const result: QuadraticSegment[] = [];
    let ok = true;
    for (let index = 0; index < pieces && ok; index++) {
      const t0 = index / pieces; const t1 = (index + 1) / pieces; const span = t1 - t0;
      const a = cubicAt(p0, p1, p2, p3, t0); const d = cubicAt(p0, p1, p2, p3, t1);
      // Derivative at the piece ends gives the sub-cubic control points: b = a + C'(t0) * span / 3.
      const deriv = (t: number): Point => {
        const u = 1 - t;
        return [3 * (u * u * (p1[0] - p0[0]) + 2 * u * t * (p2[0] - p1[0]) + t * t * (p3[0] - p2[0])),
          3 * (u * u * (p1[1] - p0[1]) + 2 * u * t * (p2[1] - p1[1]) + t * t * (p3[1] - p2[1]))];
      };
      const da = deriv(t0); const dd = deriv(t1);
      const b: Point = [a[0] + da[0] * span / 3, a[1] + da[1] * span / 3];
      const c: Point = [d[0] - dd[0] * span / 3, d[1] - dd[1] * span / 3];
      const q: Point = [(3 * (b[0] + c[0]) - (a[0] + d[0])) / 4, (3 * (b[1] + c[1]) - (a[1] + d[1])) / 4];
      for (let step = 1; step < 16; step++) {
        const s = step / 16; const w = 1 - s;
        const cubic = cubicAt(a, b, c, d, s);
        const dx = cubic[0] - (w * w * a[0] + 2 * w * s * q[0] + s * s * d[0]);
        const dy = cubic[1] - (w * w * a[1] + 2 * w * s * q[1] + s * s * d[1]);
        if (Math.sqrt(dx * dx + dy * dy) > tolerance) { ok = false; break; }
      }
      result.push({ c: q, to: index === pieces - 1 ? p3 : d });
    }
    if (ok) return result;
  }
  throw new RangeError('font.cu2qu.no-fit');
}

/** Rounding every control point to an integer moves the curve by at most sqrt(2)/2 font units. */
const ROUNDING_ALLOWANCE = 0.71;

interface TtGlyph { points: Array<{ x: number; y: number; on: boolean }>; ends: number[];
  bounds: [number, number, number, number] | null }

function toTrueTypeGlyph(path: opentype.Path, tolerance: number): TtGlyph {
  const internal = Math.max(tolerance - ROUNDING_ALLOWANCE, 0.05);
  const points: TtGlyph['points'] = []; const ends: number[] = [];
  let start: Point = [0, 0]; let current: Point = [0, 0]; let first = 0;
  const push = (point: Point, on: boolean): void => { points.push({ x: Math.round(point[0]), y: Math.round(point[1]), on }); };
  const close = (): void => {
    if (points.length > first + 1) {
      const last = points[points.length - 1]!; const head = points[first]!;
      if (last.on && last.x === head.x && last.y === head.y) points.pop();
    }
    if (points.length > first) ends.push(points.length - 1);
    first = points.length;
  };
  for (const command of path.commands) {
    if (command.type === 'M') { if (points.length > first) close(); start = [command.x, command.y]; current = start; push(start, true); }
    else if (command.type === 'L') { current = [command.x, command.y]; push(current, true); }
    else if (command.type === 'C') {
      const to: Point = [command.x, command.y];
      for (const quad of cubicToQuadratics(current, [command.x1, command.y1], [command.x2, command.y2], to, internal)) {
        push(quad.c, false); push(quad.to, true);
      }
      current = to;
    } else if (command.type === 'Q') {
      push([command.x1, command.y1], false); current = [command.x, command.y]; push(current, true);
    } else if (command.type === 'Z') { close(); current = start; }
  }
  if (points.length > first) close();
  let bounds: TtGlyph['bounds'] = null;
  for (const point of points) {
    bounds = bounds === null ? [point.x, point.y, point.x, point.y]
      : [Math.min(bounds[0], point.x), Math.min(bounds[1], point.y), Math.max(bounds[2], point.x), Math.max(bounds[3], point.y)];
  }
  return { points, ends, bounds };
}

function encodeGlyf(glyph: TtGlyph): Uint8Array {
  if (glyph.points.length === 0) return new Uint8Array(0);
  const size = 10 + glyph.ends.length * 2 + 2 + glyph.points.length * 5;
  const out = new Uint8Array((size + 3) & ~3); const view = new DataView(out.buffer);
  const b = glyph.bounds!;
  view.setInt16(0, glyph.ends.length); view.setInt16(2, b[0]); view.setInt16(4, b[1]); view.setInt16(6, b[2]); view.setInt16(8, b[3]);
  let at = 10;
  for (const end of glyph.ends) { view.setUint16(at, end); at += 2; }
  view.setUint16(at, 0); at += 2; // instructionLength
  for (const point of glyph.points) out[at++] = point.on ? 1 : 0; // long x/y deltas, no repeat flags: simple and deterministic
  let previous = 0;
  for (const point of glyph.points) { view.setInt16(at, point.x - previous); previous = point.x; at += 2; }
  previous = 0;
  for (const point of glyph.points) { view.setInt16(at, point.y - previous); previous = point.y; at += 2; }
  return out;
}

function readTables(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = new Map<string, Uint8Array>();
  for (let index = 0; index < view.getUint16(4); index++) {
    const record = 12 + index * 16;
    const tag = String.fromCharCode(...bytes.subarray(record, record + 4));
    tables.set(tag, bytes.slice(view.getUint32(record + 8), view.getUint32(record + 8) + view.getUint32(record + 12)));
  }
  return tables;
}

function writeSfnt(version: number, tables: Map<string, Uint8Array>): Uint8Array {
  const tags = [...tables.keys()].sort();
  let offset = 12 + tags.length * 16;
  const total = tags.reduce((sum, tag) => sum + ((tables.get(tag)!.length + 3) & ~3), offset);
  const out = new Uint8Array(total); const view = new DataView(out.buffer);
  let entrySelector = 0; while ((2 << entrySelector) <= tags.length) entrySelector++;
  const searchRange = (1 << entrySelector) * 16;
  view.setUint32(0, version); view.setUint16(4, tags.length); view.setUint16(6, searchRange);
  view.setUint16(8, entrySelector); view.setUint16(10, tags.length * 16 - searchRange);
  tags.forEach((tag, index) => {
    const data = tables.get(tag)!; const record = 12 + index * 16;
    for (let i = 0; i < 4; i++) out[record + i] = tag.charCodeAt(i);
    out.set(data, offset);
    view.setUint32(record + 4, checksum(out, offset, (data.length + 3) & ~3));
    view.setUint32(record + 8, offset); view.setUint32(record + 12, data.length);
    offset += (data.length + 3) & ~3;
  });
  return out;
}

/**
 * Deterministic TrueType-flavoured (`glyf`, quadratic) font: the CFF font's tables are kept (cmap, GSUB, name, OS/2)
 * and `CFF ` is replaced by `glyf`/`loca` with cubics converted by `cubicToQuadratics` to within unitsPerEm/1000
 * after integer rounding. Contour direction is preserved from the input; winding normalization is the outline
 * engine's job. `hmtx` left side bearings and `hhea` extents follow the glyph bounds, as TrueType requires.
 */
export function buildTtfFont(input: OtfFontInput): Uint8Array {
  const { font, glyphs } = buildFontModel(input);
  const tables = readTables(new Uint8Array(font.toArrayBuffer()));
  const tolerance = input.unitsPerEm / 1000;
  const converted = glyphs.map(glyph => toTrueTypeGlyph(glyph.path, tolerance));
  const encoded = converted.map(encodeGlyf);
  const glyf = new Uint8Array(encoded.reduce((sum, item) => sum + item.length, 0));
  const loca = new Uint8Array((glyphs.length + 1) * 4); const locaView = new DataView(loca.buffer);
  let at = 0;
  encoded.forEach((item, index) => { locaView.setUint32(index * 4, at); glyf.set(item, at); at += item.length; });
  locaView.setUint32(glyphs.length * 4, at);
  tables.delete('CFF ');
  tables.set('glyf', glyf); tables.set('loca', loca);
  const maxp = new Uint8Array(32); const maxView = new DataView(maxp.buffer);
  maxView.setUint32(0, 0x00010000); maxView.setUint16(4, glyphs.length);
  maxView.setUint16(6, Math.max(0, ...converted.map(item => item.points.length)));
  maxView.setUint16(8, Math.max(0, ...converted.map(item => item.ends.length)));
  maxView.setUint16(14, 1); // maxZones
  tables.set('maxp', maxp);
  const head = tables.get('head')!; const headView = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const all = converted.flatMap(item => item.bounds ? [item.bounds] : []);
  headView.setInt16(36, Math.min(0, ...all.map(item => item[0]))); headView.setInt16(38, Math.min(0, ...all.map(item => item[1])));
  headView.setInt16(40, Math.max(0, ...all.map(item => item[2]))); headView.setInt16(42, Math.max(0, ...all.map(item => item[3])));
  headView.setInt16(50, 1); // indexToLocFormat: 32-bit offsets
  const hhea = tables.get('hhea')!; const hheaView = new DataView(hhea.buffer, hhea.byteOffset, hhea.byteLength);
  const hmtx = tables.get('hmtx')!; const hmtxView = new DataView(hmtx.buffer, hmtx.byteOffset, hmtx.byteLength);
  if (hheaView.getUint16(34) !== glyphs.length || hmtx.length !== glyphs.length * 4) throw new TypeError('font.hmtx.unsupported');
  let minLsb = 0x7fff; let maxExtent = -0x8000;
  converted.forEach((item, index) => {
    const lsb = item.bounds ? item.bounds[0] : 0;
    hmtxView.setInt16(index * 4 + 2, lsb);
    if (item.bounds) { minLsb = Math.min(minLsb, lsb); maxExtent = Math.max(maxExtent, lsb + item.bounds[2] - item.bounds[0]); }
  });
  hheaView.setInt16(12, minLsb === 0x7fff ? 0 : minLsb); hheaView.setInt16(16, maxExtent === -0x8000 ? 0 : maxExtent);
  const bytes = writeSfnt(0x00010000, tables);
  fixTimestamps(bytes);
  return bytes;
}

/**
 * Stable PUA assignment (CE font compilation): existing assignments are never changed; new names, taken in name
 * order, receive the lowest free codepoint at or above `puaStart` (U+E000 by default, within the three PUA blocks).
 */
export function assignPuaCodepoints(existing: ReadonlyMap<string, number>, names: readonly string[], puaStart = 0xe000): Map<string, number> {
  const result = new Map(existing);
  const used = new Set(result.values());
  if (used.size !== result.size) throw new TypeError('font.glyph.invalid');
  const inPua = (value: number): boolean => (value >= 0xe000 && value <= 0xf8ff) || (value >= 0xf0000 && value <= 0xffffd)
    || (value >= 0x100000 && value <= 0x10fffd);
  let next = puaStart;
  for (const name of [...new Set(names)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)) {
    if (result.has(name)) continue;
    while (used.has(next)) next++;
    if (!inPua(next)) throw new RangeError('font.codepoints.exhausted');
    result.set(name, next); used.add(next);
  }
  return result;
}
