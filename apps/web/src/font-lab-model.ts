import { instantiateComponentNodes, resolveVariantNodes, type ExportProfileV1, type IconV1, type ProjectV1, type SceneNodeV1 } from '@iconforge/project-model';

/**
 * Font Lab model (UX_FLOWS "Font Lab"; WU-32). Pure and dependency-light: the Font Lab panel, the export dialog and the
 * tests share it, and the shell never pulls the font compiler. The conflict rules mirror `compileFontProfile`, so a row
 * flagged here is exactly a row the compiler would reject.
 */
export type FontProfileV1 = Extract<ExportProfileV1, { target: 'font' }>;
export type FontOptions = FontProfileV1['options'];
export type IconFont = NonNullable<IconV1['font']>;
export type FontFormat = FontOptions['formats'][number];

export const FONT_PROFILE_NAME = 'icon-font';
export const FONT_PROFILE_ID = '0198e09b-a810-7000-8000-00000000e005';
export const FONT_FORMATS: readonly FontFormat[] = ['otf', 'ttf', 'woff2'];
export const UNITS_PER_EM_CHOICES: readonly FontOptions['unitsPerEm'][] = [1000, 1024, 2048];
/** The raster comparison gate at 48 px (ROADMAP Phase 7 exit; TECHNOLOGY_SPIKES S-05). */
export const IOU_GATE = 0.98;
export const VERIFY_SIZE = 48;

const inPua = (value: number): boolean => (value >= 0xe000 && value <= 0xf8ff) || (value >= 0xf0000 && value <= 0xffffd)
  || (value >= 0x100000 && value <= 0x10fffd);
const byName = (a: { name: string }, b: { name: string }): number => a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
export const hexOf = (codepoint: number): string => codepoint.toString(16).toUpperCase().padStart(4, '0');

export function defaultFontOptions(project: ProjectV1): FontOptions {
  const family = project.name.replace(/[^A-Za-z0-9 ]/g, '').replace(/ +/g, ' ').trim().slice(0, 31).trim() || 'IconForge Icons';
  return { family, formats: ['otf', 'woff2'], unitsPerEm: 1000, puaStart: 0xe000, ligatures: true, cssPrefix: 'if', mergeLayers: false };
}

/** The project's font profile (the first one), or null before Font Lab or the export dialog has created one. */
export function fontProfileOf(project: ProjectV1): FontProfileV1 | null {
  return project.exportProfiles.find((profile): profile is FontProfileV1 => profile.target === 'font') ?? null;
}

export function fontOptionsOf(project: ProjectV1): FontOptions {
  return { ...defaultFontOptions(project), ...fontProfileOf(project)?.options };
}

export function fontProfileFor(project: ProjectV1, options: FontOptions): FontProfileV1 {
  const existing = fontProfileOf(project);
  return { id: existing?.id ?? FONT_PROFILE_ID, name: existing?.name ?? FONT_PROFILE_NAME, target: 'font', options };
}

/** "E000", "U+E000" or "0xE000" to a number; null when it is not hexadecimal. */
export function parseCodepoint(text: string): number | null {
  const match = /^(?:u\+|0x)?([0-9a-f]{1,6})$/i.exec(text.trim());
  return match ? Number.parseInt(match[1]!, 16) : null;
}

export interface GlyphTarget { label: string; icon: IconV1; variantId?: string }

/** One glyph per icon and per variant (`icon-variant`), in name order, exactly as the compiler builds them. */
export function glyphTargets(project: ProjectV1): GlyphTarget[] {
  const list: GlyphTarget[] = [];
  for (const icon of [...project.icons].sort(byName)) {
    list.push({ label: icon.name, icon });
    for (const variant of [...icon.variants].sort(byName)) list.push({ label: `${icon.name}-${variant.name}`, icon, variantId: variant.id });
  }
  return list;
}

/** Lowest free codepoint per glyph from `puaStart` in name order; persisted base-icon codepoints are kept (same as the compiler). */
export function plannedCodepoints(project: ProjectV1, options: Pick<FontOptions, 'puaStart'>): Map<string, number> {
  const targets = glyphTargets(project);
  const result = new Map<string, number>();
  const used = new Set<number>();
  for (const target of targets) {
    const codepoint = target.variantId ? undefined : target.icon.font?.codepoint;
    if (codepoint !== undefined && inPua(codepoint) && !used.has(codepoint)) { result.set(target.label, codepoint); used.add(codepoint); }
  }
  let next = options.puaStart;
  for (const target of [...targets].sort((a, b) => a.label < b.label ? -1 : a.label > b.label ? 1 : 0)) {
    if (result.has(target.label)) continue;
    while (used.has(next)) next++;
    if (!inPua(next)) break;
    result.set(target.label, next); used.add(next);
  }
  return result;
}

/** Codepoints a build would auto-assign to base icons that have none (what Font Lab and the export persist). */
export function pendingCodepoints(project: ProjectV1, options: Pick<FontOptions, 'puaStart'>): Record<string, number> {
  const planned = plannedCodepoints(project, options);
  const out: Record<string, number> = {};
  for (const icon of project.icons) {
    const codepoint = planned.get(icon.name);
    if (icon.font?.codepoint === undefined && codepoint !== undefined) out[icon.id] = codepoint;
  }
  return out;
}

export interface FontRow {
  iconId: string; name: string; glyphName: string; codepoint: number | null; persisted: boolean; ligature: string;
  advance: number | null; lsb: number | null; variants: number;
}

export function fontRows(project: ProjectV1, options: FontOptions): FontRow[] {
  const planned = plannedCodepoints(project, options);
  return [...project.icons].sort(byName).map(icon => ({
    iconId: icon.id, name: icon.name, glyphName: icon.font?.glyphName ?? icon.name,
    codepoint: planned.get(icon.name) ?? null, persisted: icon.font?.codepoint !== undefined,
    ligature: icon.font?.ligature ?? icon.name, advance: icon.font?.advance ?? null, lsb: icon.font?.lsb ?? null,
    variants: icon.variants.length,
  }));
}

export interface FontDiagnostic {
  code: string; severity: 'error' | 'warning' | 'info'; label: string; iconId: string; message: string;
}

const GLYPH_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,62}$/;
const LIGATURE = /^[A-Za-z0-9_-]{2,64}$/;

function scanLayers(project: ProjectV1, nodes: readonly SceneNodeV1[], layered: boolean, found: { dash: boolean; layered: boolean }, depth = 0): void {
  if (depth > 32) return;
  for (const node of nodes) {
    if (!node.visible) continue;
    const translucent = layered || node.role === 'secondary' || (node.opacity !== undefined && node.opacity < 1);
    if (translucent) found.layered = true;
    if ('stroke' in node && node.stroke?.dash?.length && node.stroke.paint.kind !== 'none' && node.stroke.width > 0) found.dash = true;
    if (node.type === 'group') scanLayers(project, node.children, translucent, found, depth + 1);
    else if (node.type === 'instance') {
      try { scanLayers(project, instantiateComponentNodes(project, node), translucent, found, depth + 1); } catch { /* unresolved instances are reported elsewhere */ }
    }
  }
}

/**
 * Conflicts and pre-compile flags for the whole mapping: duplicate or out-of-range codepoints, invalid or duplicate
 * glyph names and ligatures, and dashed strokes or duotone layers (which the compiler refuses unless layers are merged).
 */
export function fontDiagnostics(project: ProjectV1, options: FontOptions): FontDiagnostic[] {
  const out: FontDiagnostic[] = [];
  const add = (code: string, severity: FontDiagnostic['severity'], target: GlyphTarget, message: string): void => {
    out.push({ code, severity, label: target.label, iconId: target.icon.id, message });
  };
  const targets = glyphTargets(project);
  const codepoints = new Map<number, string>();
  const names = new Map<string, string>();
  const ligatures = new Map<string, string>();
  for (const target of targets) {
    const font = target.variantId ? undefined : target.icon.font;
    if (font?.codepoint !== undefined) {
      if (!Number.isInteger(font.codepoint) || !inPua(font.codepoint)) add('font.codepoint.invalid', 'error', target, `Codepoint U+${hexOf(font.codepoint)} is outside the private use ranges`);
      else if (codepoints.has(font.codepoint)) add('font.codepoint.duplicate', 'error', target, `Codepoint U+${hexOf(font.codepoint)} is already used by ${codepoints.get(font.codepoint)}`);
      else codepoints.set(font.codepoint, target.label);
    }
    const glyph = font?.glyphName ?? target.label;
    if (!GLYPH_NAME.test(glyph) || glyph === 'space' || /^uni[0-9A-F]{4,6}$/.test(glyph)) add('font.glyph-name.invalid', 'error', target, `Glyph name "${glyph}" must start with a letter and use A-Z, a-z, 0-9, - or _`);
    else if (names.has(glyph)) add('font.glyph-name.duplicate', 'error', target, `Glyph name "${glyph}" is already used by ${names.get(glyph)}`);
    names.set(glyph, target.label);
    if (options.ligatures) {
      const ligature = font?.ligature ?? target.label;
      if (!LIGATURE.test(ligature)) add('font.ligature.invalid', 'error', target, `Ligature "${ligature}" must be 2 to 64 characters of A-Z, a-z, 0-9, - or _`);
      else if (ligatures.has(ligature)) add('font.ligature.duplicate', 'error', target, `Ligature "${ligature}" is already used by ${ligatures.get(ligature)}`);
      ligatures.set(ligature, target.label);
    }
    const found = { dash: false, layered: false };
    try { scanLayers(project, resolveVariantNodes(target.icon, target.variantId), false, found); } catch { continue; }
    if (found.dash) add('font.dash-unsupported', 'error', target, 'Dashed strokes cannot be represented in a font glyph. Remove the dash or leave this icon out of the font.');
    if (found.layered && !options.mergeLayers) add('font.duotone-unsupported', 'error', target, 'Opacity and duotone secondary layers cannot be represented in a monochrome glyph. Turn on "Merge layers" to merge them.');
    else if (found.layered) add('font.layers-merged', 'info', target, 'Duotone and translucent layers are merged into one solid glyph.');
  }
  return out;
}

/** Flags shown in the export dialog before compile: only the glyph-blocking ones, one line per icon. */
export function fontExportWarnings(project: ProjectV1): string[] {
  return fontDiagnostics(project, fontOptionsOf(project)).filter(item => item.severity === 'error')
    .map(item => `${item.label}: ${item.message}`);
}

/** Soft IoU of two equally sized alpha masks (sum of minima over sum of maxima); 1 when both are empty. */
export function maskIou(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let lo = 0;
  let hi = 0;
  for (let index = 0; index < a.length; index++) { lo += Math.min(a[index]!, b[index]!); hi += Math.max(a[index]!, b[index]!); }
  return hi === 0 ? 1 : lo / hi;
}

/** The text a codepoint or ligature test types: every glyph's character, then every ligature name, separated by spaces. */
export function defaultTestText(glyphs: readonly { codepoint: number; ligature?: string }[]): string {
  return [...glyphs.map(glyph => String.fromCodePoint(glyph.codepoint)), ...glyphs.flatMap(glyph => glyph.ligature ? [glyph.ligature] : [])].join(' ');
}

/** Rewrites the root element so the SVG covers exactly the glyph's em square (viewBox mapping of CE stage 5) at `size` px. */
export function glyphReferenceSvg(svg: string, region: [number, number, number, number], size: number): string {
  return svg.replace(/<svg\b[^>]*>/, tag => tag.replace(/\sviewBox="[^"]*"/, '').replace(/\swidth="[^"]*"/, '').replace(/\sheight="[^"]*"/, '')
    .replace('<svg', `<svg viewBox="${region.join(' ')}" width="${size}" height="${size}"`));
}
