import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { assertProject, canonicalJson, type ExportProfileV1, type IconV1, type PathDataV1, type ProjectV1 } from '@iconforge/project-model';
import { assignPuaCodepoints, WOFF2_WASM_SHA256, buildOtfFont, buildTtfFont, encodeWoff2, verifyFontBytes, type FilledFontGlyph,
  type OtfFontInput } from '@iconforge/export-font';
import { licenceArtifacts } from './licence.js';
import { CompileSelfCheckError, type CompileDiagnostic } from './self-check.js';
import { describeArtifacts, sortArtifacts, controlLabels, type BuildManifestV1, type SvgProfileBuild } from './svg-profile.js';
import { normalizeWinding, outlineIconForFont, type FontOutlineDiagnostic, type OutlinePort } from './font-outline.js';

/**
 * WU-31 font profile compiler (COMPILER_EXPORTS "Font compilation", ADR-023). A separate entry point
 * (`@iconforge/compiler-core/font`) so opentype.js and the WOFF2 glue stay out of the compiler worker's base chunk.
 */
export { WOFF2_WASM_SHA256 } from '@iconforge/export-font';
export const FONT_COMPILER_VERSION = '0.4.0';
export const FONT_PATHS = { otf: 'fonts/icons.otf', ttf: 'fonts/icons.ttf', woff2: 'fonts/icons.woff2' } as const;
export type FontProfile = Extract<ExportProfileV1, { target: 'font' }>;

export interface FontCompilePorts {
  outline: OutlinePort;
  /** Pinned `woff2-encode-wasm` encoder bytes; required when the profile lists `woff2`. */
  woff2Wasm?: Uint8Array;
}
export interface FontGlyphEntry { name: string; glyph: string; codepoint: number; ligature?: string; icon: string; variant?: string }
export interface FontProfileBuild extends SvgProfileBuild {
  glyphs: FontGlyphEntry[];
  /** Info diagnostics (degenerate contours dropped, empty glyphs). Errors abort the compile instead. */
  diagnostics: FontOutlineDiagnostic[];
  /** Codepoints auto-assigned to base icons without a persisted one, keyed by icon id (persist via `icon.updateMetadata`). */
  assignedCodepoints: Record<string, number>;
}

const encoder = new TextEncoder();
const hash = (bytes: Uint8Array): string => bytesToHex(sha256(bytes));
const byName = (a: { name: string }, b: { name: string }): number => a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
const inPua = (value: number): boolean => (value >= 0xe000 && value <= 0xf8ff) || (value >= 0xf0000 && value <= 0xffffd)
  || (value >= 0x100000 && value <= 0x10fffd);

export function fontFamilyName(family: string): string {
  return family.replace(/[^A-Za-z0-9 ]/g, '').replace(/ +/g, ' ').trim().slice(0, 31).trim();
}

export function fontCompilerVersion(ports: FontCompilePorts, profile: FontProfile): string {
  const woff2 = profile.options.formats.includes('woff2') && ports.woff2Wasm ? `.woff2-${hash(ports.woff2Wasm).slice(0, 16)}` : '';
  return `${FONT_COMPILER_VERSION}+wasm.outline-${ports.outline.wasmSha256.slice(0, 16)}${woff2}`;
}

function profileOf(input: ProjectV1, profileName: string): { project: ProjectV1; profile: FontProfile } {
  const project = assertProject(input);
  const matching = project.exportProfiles.filter(candidate => candidate.name === profileName);
  if (matching.length > 1) throw new TypeError('compile.profile.ambiguous');
  const profile = matching[0];
  if (!profile) throw new TypeError('compile.profile.not-found');
  if (profile.target !== 'font') throw new TypeError('compile.profile.unsupported');
  if (!project.icons.length) throw new TypeError('compile.project.no-icons');
  const { formats, cssPrefix, puaStart, family } = profile.options;
  if (!formats.length || new Set(formats).size !== formats.length) throw new TypeError('font.formats.invalid');
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(cssPrefix)) throw new TypeError('font.css-prefix.invalid');
  if (!Number.isInteger(puaStart) || !inPua(puaStart)) throw new TypeError('font.pua-start.invalid');
  if (!fontFamilyName(family)) throw new TypeError('font.family.invalid');
  return { project, profile };
}

interface GlyphTarget { label: string; icon: IconV1; variantId?: string; variant?: string }

function glyphTargets(project: ProjectV1): GlyphTarget[] {
  const list: GlyphTarget[] = [];
  for (const icon of [...project.icons].sort(byName)) {
    list.push({ label: icon.name, icon });
    for (const variant of [...icon.variants].sort(byName)) {
      list.push({ label: `${icon.name}-${variant.name}`, icon, variantId: variant.id, variant: variant.name });
    }
  }
  return list;
}

const escapeHtml = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const hex = (codepoint: number): string => codepoint.toString(16).toUpperCase().padStart(4, '0');

export function buildFontCss(family: string, prefix: string, formats: readonly ('otf' | 'ttf' | 'woff2')[], ligatures: boolean,
  glyphs: readonly FontGlyphEntry[]): string {
  const order = (['woff2', 'otf', 'ttf'] as const).filter(format => formats.includes(format));
  const kind = { woff2: 'woff2', otf: 'opentype', ttf: 'truetype' } as const;
  const lines = ['@font-face {', `  font-family: "${family}";`,
    `  src: ${order.map(format => `url("${FONT_PATHS[format]}") format("${kind[format]}")`).join(', ')};`,
    '  font-style: normal;', '  font-weight: 400;', '  font-display: block;', '}', '',
    `.${prefix} {`, `  font-family: "${family}";`, '  font-style: normal;', '  font-weight: 400;', '  font-variant: normal;',
    '  line-height: 1;', '  text-transform: none;', '  letter-spacing: normal;', '  white-space: nowrap;', '  display: inline-block;',
    '  speak: never;', '  -webkit-font-smoothing: antialiased;', '  -moz-osx-font-smoothing: grayscale;',
    ...(ligatures ? ['  font-feature-settings: "liga";', '  font-variant-ligatures: common-ligatures;'] : []), '}', ''];
  for (const glyph of glyphs) lines.push(`.${prefix}-${glyph.name}::before { content: "\\${glyph.codepoint.toString(16)}"; }`);
  return `${lines.join('\n')}\n`;
}

export function buildFontDemo(family: string, prefix: string, ligatures: boolean, glyphs: readonly FontGlyphEntry[]): string {
  const title = escapeHtml(family);
  const rows = glyphs.map(glyph => `<li><span class="${prefix} ${prefix}-${escapeHtml(glyph.name)}" aria-hidden="true"></span>`
    + `<code>${escapeHtml(glyph.name)}</code><code>U+${hex(glyph.codepoint)}</code>`
    + (ligatures && glyph.ligature ? `<span class="${prefix}" aria-hidden="true">${escapeHtml(glyph.ligature)}</span>` : '')
    + '</li>');
  return ['<!doctype html>', '<html lang="en">', '<head>', '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">', `<title>${title}</title>`,
    '<link rel="stylesheet" href="icons.css">',
    '<style>body{font:14px/1.4 system-ui,sans-serif;margin:24px}ul{list-style:none;padding:0;display:grid;'
    + 'grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px}li{display:flex;flex-direction:column;gap:4px;'
    + 'padding:12px;border:1px solid #ccc;border-radius:6px}li .' + prefix + '{font-size:32px}</style>',
    '</head>', '<body>', `<h1>${title}</h1>`, `<p>${glyphs.length} glyphs. Use <code>&lt;span class="${prefix} ${prefix}-name"&gt;&lt;/span&gt;</code>`
    + (ligatures ? ` or the icon name as text inside <code>class="${prefix}"</code>` : '') + '.</p>',
    `<ul>${rows.join('')}</ul>`, '</body>', '</html>', ''].join('\n');
}

function fail(diagnostics: CompileDiagnostic[]): never { throw new CompileSelfCheckError(diagnostics); }

/**
 * Pure (async only for WASM instantiation) compile query: outline stage → OTF/TTF/WOFF2 → re-parse → icons.css,
 * demo.html, licences and a manifest whose `glyphs` map name ↔ codepoint ↔ glyph. Any error diagnostic throws
 * `CompileSelfCheckError` and no partial build is returned.
 */
export async function compileFontProfile(input: ProjectV1, profileName: string, ports: FontCompilePorts): Promise<FontProfileBuild> {
  const { project, profile } = profileOf(input, profileName);
  const { formats, unitsPerEm, puaStart, ligatures, cssPrefix, mergeLayers = false } = profile.options;
  if (formats.includes('woff2') && !ports.woff2Wasm) throw new TypeError('font.woff2-unavailable: no encoder');
  if (ports.woff2Wasm && hash(ports.woff2Wasm) !== WOFF2_WASM_SHA256) throw new TypeError('font.woff2-unavailable: hash mismatch');
  const family = fontFamilyName(profile.options.family);
  const errors: CompileDiagnostic[] = [];
  const error = (code: string, path: string, message: string): void => { errors.push({ code: code as `font.${string}`, severity: 'error', path, message }); };
  const targets = glyphTargets(project);

  // Codepoints: persisted base-icon assignments are kept; everything else gets the lowest free PUA codepoint in name order.
  const persisted = new Map<string, number>();
  const owner = new Map<number, string>();
  for (const target of targets) {
    const codepoint = target.variantId ? undefined : target.icon.font?.codepoint;
    if (codepoint === undefined) continue;
    if (!Number.isInteger(codepoint) || codepoint < 0xe000 || codepoint > 0x10fffd) error('font.codepoint.invalid', target.label, `Codepoint U+${hex(codepoint)} is outside the supported range`);
    else if (owner.has(codepoint)) error('font.codepoint.duplicate', target.label, `Codepoint U+${hex(codepoint)} is already used by ${owner.get(codepoint)}`);
    else { owner.set(codepoint, target.label); persisted.set(target.label, codepoint); }
  }
  if (errors.length) fail(errors);
  let codepoints: Map<string, number>;
  try { codepoints = assignPuaCodepoints(persisted, targets.map(target => target.label), puaStart); }
  catch { fail([{ code: 'font.codepoints.exhausted', severity: 'error', path: 'fonts', message: 'No free private-use codepoints remain' }]); }

  const glyphNames = new Map<string, string>();
  const ligatureOwners = new Map<string, string>();
  const entries: FontGlyphEntry[] = [];
  for (const target of targets) {
    const glyph = target.variantId ? target.label : target.icon.font?.glyphName ?? target.label;
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(glyph) || glyph === 'space' || /^uni[0-9A-F]{4,6}$/.test(glyph)) error('font.glyph-name.invalid', target.label, `Glyph name "${glyph}" must start with a letter and use A-Z, a-z, 0-9, - or _`);
    else if (glyphNames.has(glyph)) error('font.glyph-name.duplicate', target.label, `Glyph name "${glyph}" is already used by ${glyphNames.get(glyph)}`);
    glyphNames.set(glyph, target.label);
    let ligature: string | undefined;
    if (ligatures) {
      ligature = target.variantId ? target.label : target.icon.font?.ligature ?? target.label;
      if (!/^[A-Za-z0-9_-]{2,64}$/.test(ligature)) error('font.ligature.invalid', target.label, `Ligature "${ligature}" must be 2 to 64 characters of A-Z, a-z, 0-9, - or _`);
      else if (ligatureOwners.has(ligature)) error('font.ligature.duplicate', target.label, `Ligature "${ligature}" is already used by ${ligatureOwners.get(ligature)}`);
      ligatureOwners.set(ligature, target.label);
    }
    entries.push({ name: target.label, glyph, codepoint: codepoints.get(target.label)!, icon: target.icon.name,
      ...(target.variant ? { variant: target.variant } : {}), ...(ligature ? { ligature } : {}) });
  }

  // Outline stage (CE stages 1 to 4) for every glyph; stage 5 (viewBox → font units) via the glyph viewBox below.
  const info: FontOutlineDiagnostic[] = [];
  const outlines: PathDataV1[] = [];
  for (const target of targets) {
    const result = outlineIconForFont(project, target.icon, ports.outline, { label: target.label, mergeLayers, flavour: 'cff',
      ...(target.variantId ? { variantId: target.variantId } : {}) });
    for (const item of result.diagnostics) {
      if (item.severity === 'error') error(item.code, item.path, item.nodeId ? `${item.message} (node ${item.nodeId})` : item.message);
      else info.push(item);
    }
    outlines.push(result.path);
  }
  if (errors.length) fail(errors);

  const gridHeight = project.designSystem.grid.height;
  const descender = -Math.round(0.125 * unitsPerEm);
  const glyphInput = (flavour: 'cff' | 'glyf'): OtfFontInput => ({ family, unitsPerEm, ligatures, descender,
    glyphs: targets.map((target, index): FilledFontGlyph => {
      const [vx, vy, , vh] = target.icon.viewBox;
      const metrics = target.variantId ? undefined : target.icon.font;
      const entry = entries[index]!;
      return { name: entry.glyph, codepoint: entry.codepoint, ...(entry.ligature ? { ligature: entry.ligature } : {}),
        ...(metrics?.advance !== undefined ? { advance: metrics.advance } : {}), ...(metrics?.lsb !== undefined ? { lsb: metrics.lsb } : {}),
        // Uniform scale unitsPerEm / grid.height with the viewBox bottom on the descender (CE stage 5).
        viewBox: [vx, vy + vh - gridHeight, gridHeight, gridHeight],
        path: flavour === 'cff' ? outlines[index]! : normalizeWinding(outlines[index]!, 'glyf') };
    }) });

  const artifacts: Record<string, Uint8Array> = {};
  const ligatureInputs = new Set<number>();
  for (const entry of entries) for (const character of entry.ligature ?? '') if (character !== ' ') ligatureInputs.add(character.codePointAt(0)!);
  const glyphCount = 2 + ligatureInputs.size + entries.length;
  const expected = entries.map(entry => entry.codepoint);
  try {
    const otf = buildOtfFont(glyphInput('cff'));
    verifyFontBytes(otf, 'otf', expected, glyphCount);
    if (formats.includes('otf')) artifacts[FONT_PATHS.otf] = otf;
    if (formats.includes('ttf')) {
      const ttf = buildTtfFont(glyphInput('glyf'));
      verifyFontBytes(ttf, 'ttf', expected, glyphCount);
      artifacts[FONT_PATHS.ttf] = ttf;
    }
    if (formats.includes('woff2')) {
      const woff2 = await encodeWoff2(otf, ports.woff2Wasm!);
      verifyFontBytes(woff2, 'woff2', expected, glyphCount);
      artifacts[FONT_PATHS.woff2] = woff2;
    }
  } catch (cause) {
    fail([{ code: 'compile.font.invalid', severity: 'error', path: 'fonts',
      message: cause instanceof Error ? cause.message : String(cause) }]);
  }
  artifacts['icons.css'] = encoder.encode(buildFontCss(family, cssPrefix, formats, ligatures, entries));
  artifacts['demo.html'] = encoder.encode(buildFontDemo(family, cssPrefix, ligatures, entries));
  Object.assign(artifacts, licenceArtifacts(project));
  const manifest: BuildManifestV1 = {
    format: 'iconforge-build', formatVersion: 1,
    projectContentSha256: hash(encoder.encode(canonicalJson(project))),
    compilerVersion: fontCompilerVersion(ports, profile),
    profile: { name: profile.name, optionsSha256: hash(encoder.encode(canonicalJson(profile.options))) },
    artifacts: describeArtifacts(artifacts),
    glyphs: entries.map(({ name, glyph, codepoint, ligature }) => ({ name, glyph, codepoint, ...(ligature ? { ligature } : {}) })),

    ...controlLabels(project),
  };
  const assignedCodepoints: Record<string, number> = {};
  for (const target of targets) {
    if (!target.variantId && !persisted.has(target.label)) assignedCodepoints[target.icon.id] = codepoints.get(target.label)!;
  }
  return { artifacts: sortArtifacts(artifacts), manifest, manifestBytes: encoder.encode(canonicalJson(manifest)),
    glyphs: entries, diagnostics: info, assignedCodepoints };
}
