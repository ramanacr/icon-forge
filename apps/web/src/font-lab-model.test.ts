import { describe, expect, it } from 'vitest';
import { defaultTestText, glyphReferenceSvg, hexOf, maskIou, parseCodepoint } from './font-lab-model.js';

describe('Font Lab helpers', () => {
  it('parses hexadecimal codepoints in the common spellings', () => {
    expect(parseCodepoint('E000')).toBe(0xe000);
    expect(parseCodepoint(' u+f0001 ')).toBe(0xf0001);
    expect(parseCodepoint('0xe0ff')).toBe(0xe0ff);
    expect(parseCodepoint('xyz')).toBeNull();
    expect(parseCodepoint('')).toBeNull();
    expect(hexOf(0xe0)).toBe('00E0');
  });

  it('computes a soft IoU', () => {
    expect(maskIou([0, 0], [0, 0])).toBe(1);
    expect(maskIou([255, 0], [255, 0])).toBe(1);
    expect(maskIou([255, 0], [0, 255])).toBe(0);
    expect(maskIou([255, 128], [255, 0])).toBeCloseTo(255 / 383, 6);
  });

  it('builds the test text from codepoints then ligatures', () => {
    expect(defaultTestText([{ codepoint: 0xe000, ligature: 'home' }, { codepoint: 0xe001 }])).toBe('  home');
  });

  it('retargets the root svg to the glyph em square', () => {
    const source = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 16" width="24" height="16"><path d="M0 0"/></svg>';
    expect(glyphReferenceSvg(source, [0, -8, 24, 24], 384)).toBe(
      '<svg viewBox="0 -8 24 24" width="384" height="384" xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>');
  });
});
