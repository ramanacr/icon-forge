import type { ExportProfileV1, ProjectV1 } from '../../../packages/project-model/src/types.js';
import { GOLDEN_CASES, type GoldenCase } from './golden.js';

/**
 * WU-20/WU-21 raster goldens: the SVG golden projects plus PNG and ICO profiles (separate from `GOLDEN_CASES` so the
 * SVG/sprite hashes stay pinned). Fixed ids keep Node, the CLI and every browser engine on identical bytes.
 */
const pid = (n: number): string => `0198e09b-a810-7000-8000-${(0x5000 + n).toString(16).padStart(12, '0')}`;
const png = (n: number, name: string, options: Extract<ExportProfileV1, { target: 'png' }>['options']): ExportProfileV1 =>
  ({ id: pid(n), name, target: 'png', options });
const ico = (n: number, name: string, options: Extract<ExportProfileV1, { target: 'ico' }>['options']): ExportProfileV1 =>
  ({ id: pid(n), name, target: 'ico', options });

function withProfiles(name: string, profiles: ExportProfileV1[], mutate: (project: ProjectV1) => void = () => {}): GoldenCase {
  const project = structuredClone(GOLDEN_CASES[name]!.project);
  project.exportProfiles = profiles;
  mutate(project);
  return { project, profiles: profiles.map(profile => profile.name) };
}

export const RASTER_GOLDEN_CASES: Record<string, GoldenCase> = {
  'minimal-1-icon': withProfiles('minimal-1-icon', [
    png(1, 'web-png', { sizes: [64, 16, 32], theme: 'light', padding: 0 }),
    ico(2, 'app-ico', { sizes: [16, 32, 48, 64, 256], theme: 'light' })]),
  'outline-24': withProfiles('outline-24', [
    png(3, 'web-png', { sizes: [16, 24, 48], theme: 'light', padding: 0 }),
    png(4, 'dark-png', { sizes: [32], theme: 'dark', padding: 0 }),
    ico(5, 'app-ico', { sizes: [16, 24, 32, 48], theme: 'dark' })]),
  filled: withProfiles('filled', [
    png(6, 'web-png', { sizes: [16, 96, 512], theme: 'light', padding: 8 }),
    ico(7, 'app-ico', { sizes: [128, 256], theme: 'light' })]),
  duotone: withProfiles('duotone', [png(8, 'web-png', { sizes: [20, 48], theme: 'light', padding: 0 }),
    ico(9, 'app-ico', { sizes: [16, 32], theme: 'light' })]),
  'tokenized-colors': withProfiles('tokenized-colors', [
    png(10, 'light-png', { sizes: [32, 64], theme: 'light', padding: 12 }),
    png(11, 'dark-png', { sizes: [32, 64], theme: 'dark', padding: 12 }),
    ico(12, 'app-ico', { sizes: [16, 48, 64], theme: 'dark' })]),
  'unicode-names-ordering': withProfiles('unicode-names-ordering', [
    png(13, 'web-png', { sizes: [16, 32], theme: 'light', padding: 0 }),
    ico(14, 'app-ico', { sizes: [16, 32], theme: 'light' })]),
  'non-square-variants': withProfiles('minimal-1-icon', [
    png(15, 'web-png', { sizes: [16, 40], theme: 'dark', padding: 5 }),
    ico(16, 'app-ico', { sizes: [16, 32, 64], theme: 'light' })], project => {
    const icon = project.icons[0]!;
    icon.viewBox = [0, 0, 24, 16];
    icon.variants = [{ id: pid(0x20), name: 'bare', dimensions: {}, overrides: [{ op: 'hide', nodeId: icon.nodes[0]!.id }] }];
  }),
};
