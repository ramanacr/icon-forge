import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { assertProject, canonicalJson, canonicalNumber, opticalMasterFor, quantize, type ExportProfileV1, type IconV1, type ProjectV1 } from '@iconforge/project-model';
import { serializeIconSvg, type SvgSerializeOptions } from '@iconforge/export-svg';
import { decodePng } from '@iconforge/export-raster/png';
import { decodeIco, encodeIco, ICO_SIZES } from '@iconforge/export-ico';
import { licenceArtifacts } from './licence.js';
import { assertSelfCheck, selfCheckIconSvg, type CompileDiagnostic } from './self-check.js';
import { describeArtifacts, sortArtifacts, controlLabels, type BuildManifestV1, type SvgProfileBuild } from './svg-profile.js';

/** Port implemented by `@iconforge/export-raster` (structural, so compiler-core never loads WASM itself). */
export interface RasterizerPort {
  readonly wasmSha256: string;
  render(svg: string, size: number): { png: Uint8Array; width: number; height: number };
}

export const RASTER_COMPILER_VERSION = '0.3.0';
export const PNG_SIZE_MIN = 16;
export const PNG_SIZE_MAX = 512;
export const PNG_PADDING_MAX = 40;
/** Colour `currentColor` resolves to when rasterized: black on the light theme, white on the dark theme. */
export const RASTER_CURRENT_COLOR = { light: '#000000', dark: '#ffffff' } as const;

const encoder = new TextEncoder();
const hash = (bytes: Uint8Array): string => bytesToHex(sha256(bytes));
const byName = (a: { name: string }, b: { name: string }): number => a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

export function rasterCompilerVersion(rasterizer: RasterizerPort): string {
  return `${RASTER_COMPILER_VERSION}+wasm.resvg-${rasterizer.wasmSha256.slice(0, 16)}`;
}

function checkSizes(sizes: readonly number[], allowed: (size: number) => boolean, code: string): number[] {
  if (!sizes.length || sizes.length > 16 || new Set(sizes).size !== sizes.length || !sizes.every(allowed)) {
    throw new TypeError(code);
  }
  return [...sizes].sort((a, b) => a - b);
}

/**
 * Rewrite the canonical SVG root for rasterization: padding is a percentage of the output width on every side,
 * `square` grows the shorter viewBox axis symmetrically (ICO frames are square), and `color` resolves `currentColor`.
 */
export function rasterSource(svg: string, viewBox: IconV1['viewBox'], padding: number, square: boolean, theme: 'light' | 'dark'): string {
  let [x, y, width, height] = viewBox;
  if (square && width !== height) {
    const side = Math.max(width, height);
    x -= (side - width) / 2;
    y -= (side - height) / 2;
    width = height = side;
  }
  if (padding > 0) {
    const pad = (width * padding) / (100 - 2 * padding);
    x -= pad; y -= pad; width += 2 * pad; height += 2 * pad;
  }
  const box = [x, y, width, height].map(value => canonicalNumber(quantize(value, 6))).join(' ');
  const rooted = svg.replace(/ viewBox="[^"]*"/, ` viewBox="${box}"`);
  if (rooted === svg && box !== viewBox.map(value => canonicalNumber(value)).join(' ')) throw new TypeError('raster.source.invalid');
  return rooted.replace('<svg ', `<svg color="${RASTER_CURRENT_COLOR[theme]}" `);
}

interface RasterTarget { path: string; icon: IconV1; variantId?: string; label: string }

function targets(project: ProjectV1, suffix: (name: string) => string): RasterTarget[] {
  const list: RasterTarget[] = [];
  const seen = new Set<string>();
  const add = (icon: IconV1, name: string, variantId?: string): void => {
    const path = suffix(name);
    if (seen.has(path)) throw new TypeError('raster.path-collision');
    seen.add(path);
    list.push({ path, icon, label: name, ...(variantId ? { variantId } : {}) });
  };
  for (const icon of [...project.icons].sort(byName)) {
    add(icon, icon.name);
    // Optical-size masters are drawn inside the base icon's images (see `sourceFor`), not exported on their own.
    for (const variant of [...icon.variants].sort(byName)) if (!variant.opticalMaster) add(icon, `${icon.name}-${variant.name}`, variant.id);
  }
  return list;
}

/**
 * The self-checked raster source for one target at one pixel size: a variant target always draws its variant; the base draws
 * its nearest optical-size master (`opticalMasterFor`). Sources are cached per drawing.
 */
function sourceFor(project: ProjectV1, target: RasterTarget, size: number, theme: 'light' | 'dark', padding: number, square: boolean,
  cache: Map<string, string>, diagnostics: CompileDiagnostic[]): string {
  const variantId = target.variantId ?? opticalMasterFor(target.icon, size);
  const key = `${target.label}\u0000${variantId ?? ''}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const options: SvgSerializeOptions = { precision: 3, sizeAttrs: false, paintMode: 'resolved', metadata: false, theme,
    ...(variantId ? { variantId } : {}) };
  const svg = serializeIconSvg(project, target.icon, options);
  const master = variantId && !target.variantId ? target.icon.variants.find(variant => variant.id === variantId)!.name : null;
  diagnostics.push(...selfCheckIconSvg(project, target.icon, options, svg, master ? `${target.label}@${master}.svg` : `${target.label}.svg`));
  const source = rasterSource(svg, target.icon.viewBox, padding, square, theme);
  cache.set(key, source);
  return source;
}

function finish(project: ProjectV1, profile: ExportProfileV1, artifacts: Record<string, Uint8Array>,
  rasterizer: RasterizerPort): SvgProfileBuild {
  Object.assign(artifacts, licenceArtifacts(project));
  const manifest: BuildManifestV1 = {
    format: 'iconforge-build', formatVersion: 1,
    projectContentSha256: hash(encoder.encode(canonicalJson(project))),
    compilerVersion: rasterCompilerVersion(rasterizer),
    profile: { name: profile.name, optionsSha256: hash(encoder.encode(canonicalJson(profile.options))) },
    artifacts: describeArtifacts(artifacts),
    ...controlLabels(project),
  };
  return { artifacts: sortArtifacts(artifacts), manifest, manifestBytes: encoder.encode(canonicalJson(manifest)) };
}

function profileOf(input: ProjectV1, profileName: string, target: 'png' | 'ico'): { project: ProjectV1; profile: ExportProfileV1 } {
  const project = assertProject(input);
  const matching = project.exportProfiles.filter(candidate => candidate.name === profileName);
  if (matching.length > 1) throw new TypeError('compile.profile.ambiguous');
  const profile = matching[0];
  if (!profile) throw new TypeError('compile.profile.not-found');
  if (profile.target !== target) throw new TypeError('compile.profile.unsupported');
  if (!project.icons.length) throw new TypeError('compile.project.no-icons');
  return { project, profile };
}

function render(rasterizer: RasterizerPort, svg: string, size: number, path: string,
  diagnostics: CompileDiagnostic[]): { png: Uint8Array; width: number; height: number } | null {
  try {
    const result = rasterizer.render(svg, size);
    const decoded = decodePng(result.png);
    const extra = decoded.chunks.filter(chunk => ['tIME', 'tEXt', 'zTXt', 'iTXt'].includes(chunk));
    if (decoded.width !== size || decoded.height !== result.height || decoded.width !== result.width) {
      throw new TypeError(`png dimensions ${decoded.width}x${decoded.height} do not match ${size} wide`);
    }
    if (extra.length) throw new TypeError(`png carries non-deterministic chunk ${extra[0]}`);
    return result;
  } catch (error) {
    diagnostics.push({ code: 'compile.raster.invalid-png', severity: 'error', path,
      message: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

/** Pure compile query. Any stage failure throws `CompileSelfCheckError`; no partial build is returned. */
export function compilePngProfile(input: ProjectV1, profileName: string, rasterizer: RasterizerPort): SvgProfileBuild {
  const { project, profile } = profileOf(input, profileName, 'png');
  if (profile.target !== 'png') throw new TypeError('compile.profile.unsupported');
  const { sizes: requested, theme, padding } = profile.options;
  const sizes = checkSizes(requested, size => Number.isInteger(size) && size >= PNG_SIZE_MIN && size <= PNG_SIZE_MAX, 'png.sizes.invalid');
  if (!Number.isFinite(padding) || padding < 0 || padding > PNG_PADDING_MAX) throw new TypeError('png.padding.invalid');
  const artifacts: Record<string, Uint8Array> = {};
  const diagnostics: CompileDiagnostic[] = [];
  const pathFor = (name: string): string => name;
  const cache = new Map<string, string>();
  for (const target of targets(project, pathFor)) {
    for (const size of sizes) {
      const path = `${target.label}-${size}.png`;
      if (path in artifacts) throw new TypeError('raster.path-collision');
      const source = sourceFor(project, target, size, theme, padding, false, cache, diagnostics);
      const result = render(rasterizer, source, size, path, diagnostics);
      if (result) artifacts[path] = result.png;
    }
  }
  assertSelfCheck(diagnostics);
  return finish(project, profile, artifacts, rasterizer);
}

/** One multi-size `.ico` per icon and variant; frames are square renders of the same canonical SVG. */
export function compileIcoProfile(input: ProjectV1, profileName: string, rasterizer: RasterizerPort): SvgProfileBuild {
  const { project, profile } = profileOf(input, profileName, 'ico');
  if (profile.target !== 'ico') throw new TypeError('compile.profile.unsupported');
  const { sizes: requested, theme } = profile.options;
  const sizes = checkSizes(requested, size => (ICO_SIZES as readonly number[]).includes(size), 'ico.sizes.invalid');
  const artifacts: Record<string, Uint8Array> = {};
  const diagnostics: CompileDiagnostic[] = [];
  const cache = new Map<string, string>();
  for (const target of targets(project, name => name)) {
    const path = `${target.label}.ico`;
    const frames: { size: number; png: Uint8Array }[] = [];
    for (const size of sizes) {
      const source = sourceFor(project, target, size, theme, 0, true, cache, diagnostics);
      const result = render(rasterizer, source, size, `${path}#${size}`, diagnostics);
      if (result) frames.push({ size, png: result.png });
    }
    if (frames.length !== sizes.length) continue;
    try {
      const ico = encodeIco(frames);
      const decoded = decodeIco(ico);
      decoded.forEach((frame, index) => {
        if (frame.size !== sizes[index] || !equal(frame.rgba, decodePng(frames[index]!.png).rgba)) throw new TypeError(`ico.frame.mismatch ${frame.size}`);
      });
      artifacts[path] = ico;
    } catch (error) {
      diagnostics.push({ code: 'compile.raster.invalid-ico', severity: 'error', path,
        message: error instanceof Error ? error.message : String(error) });
    }
  }
  assertSelfCheck(diagnostics);
  return finish(project, profile, artifacts, rasterizer);
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
  return true;
}
