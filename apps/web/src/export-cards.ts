import type { LicenceImpact } from '@iconforge/compiler-core';

/**
 * Shell-safe export dialog model: constants and formatting only, with no runtime imports, so the initial bundle never
 * pulls the compile pipeline. The planning/compiling half lives in `export-wizard.ts` (lazy).
 */
export type ExportTarget = 'svg' | 'sprite' | 'png' | 'ico' | 'font' | 'project';

export interface ExportTargetCard { target: ExportTarget; label: string; blurb: string; unavailable?: string }

export const EXPORT_TARGETS: readonly ExportTargetCard[] = [
  { target: 'svg', label: 'SVG files', blurb: 'One clean SVG per icon in a ZIP.' },
  { target: 'sprite', label: 'SVG sprite', blurb: 'One sprite sheet with a usage page.' },
  { target: 'project', label: 'Project file', blurb: 'The whole editable project as an .iconproj file.' },
  { target: 'png', label: 'PNG images', blurb: 'Transparent bitmaps at chosen sizes.' },
  { target: 'ico', label: 'ICO', blurb: 'Windows icon files with several sizes each.' },
  { target: 'font', label: 'Icon font', blurb: 'OTF and WOFF2 fonts with CSS.', unavailable: 'Font export arrives with Font Lab (Phase 7).' },
];

export interface ExportAdvanced {
  precision: 0 | 1 | 2 | 3; idPrefix: string;
  pngSizes: number[]; icoSizes: number[]; theme: 'light' | 'dark';
  /** Percent of the output width left empty on every side of a PNG. */
  padding: number;
}
export const PNG_SIZE_CHOICES: readonly number[] = [16, 24, 32, 48, 64, 96, 128, 192, 256, 512];
export const ICO_SIZE_CHOICES: readonly number[] = [16, 24, 32, 48, 64, 128, 256];
export const DEFAULT_ADVANCED: ExportAdvanced = { precision: 3, idPrefix: 'if-', pngSizes: [16, 32, 48, 64, 128, 256],
  icoSizes: [16, 32, 48, 256], theme: 'light', padding: 0 };
export const RASTER_UNAVAILABLE_REASON = 'The raster engine could not be loaded, so PNG and ICO export are turned off. Editing and the other exports still work.';

/** Cards for the dialog; PNG and ICO are disabled with a reason once the raster engine has failed to load. */
export function exportCards(rasterFailure: boolean): ExportTargetCard[] {
  return EXPORT_TARGETS.map(card => rasterFailure && (card.target === 'png' || card.target === 'ico')
    ? { ...card, unavailable: RASTER_UNAVAILABLE_REASON } : card);
}

export function licenceImpactSummary(impact: LicenceImpact): string {
  if (!impact.entries.length) return 'No third-party licences recorded. LICENSES.txt and ATTRIBUTIONS.md are still included.';
  const parts = impact.byLicence.map(([licence, icons]) => `${licence}: ${icons.length}`);
  const attribution = impact.attributionRequired.length
    ? ` ${impact.attributionRequired.length} ${impact.attributionRequired.length === 1 ? 'icon needs' : 'icons need'} attribution; it is written to ATTRIBUTIONS.md.`
    : '';
  return `${parts.join(', ')}.${attribution}`;
}

export function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`;
}
