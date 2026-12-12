import { describe, expect, it } from 'vitest';
import { opticalMasterFor } from './scene-resolve.js';
import type { IconV1 } from './types.js';

const icon = (sizes: number[], extra: IconV1['variants'] = []): IconV1 => ({
  id: '0198e09b-a810-7000-8000-000000000101', name: 'box', aliases: [], tags: [], viewBox: [0, 0, 24, 24], nodes: [],
  accessibility: { kind: 'decorative' }, provenanceIds: [],
  variants: [...sizes.map((size, n) => ({ id: `m${size}-${n}`, name: `m${size}`, dimensions: { size }, overrides: [], opticalMaster: true as const })), ...extra],
});

describe('opticalMasterFor', () => {
  it('uses the base drawing when the icon has no masters', () => {
    expect(opticalMasterFor(icon([]), 16)).toBeUndefined();
  });

  it('picks the nearest drawing, counting the base as its grid width', () => {
    const subject = icon([16, 48]);
    expect(opticalMasterFor(subject, 12)).toBe('m16-0');
    expect(opticalMasterFor(subject, 17)).toBe('m16-0');
    expect(opticalMasterFor(subject, 24)).toBeUndefined();
    expect(opticalMasterFor(subject, 32)).toBeUndefined();
    expect(opticalMasterFor(subject, 256)).toBe('m48-1');
  });

  it('breaks a tie toward the larger drawing', () => {
    expect(opticalMasterFor(icon([16]), 20)).toBeUndefined();
    expect(opticalMasterFor(icon([16, 32]), 28)).toBe('m32-1');
  });

  it('ignores variants that are not masters, even when they set a size', () => {
    expect(opticalMasterFor(icon([], [{ id: 'plain', name: 'plain', dimensions: { size: 16 }, overrides: [] }]), 16)).toBeUndefined();
  });
});
