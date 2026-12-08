import { describe, expect, it } from 'vitest';
import { colorHex, linearToSrgbByte, parseColor, srgbToLinear } from './color.js';
import { ImportError } from './errors.js';
import { describeImportError } from './messages.js';
import { prepareSvgImportSync } from './node.js';
import { MAX_GRADIENT_STOPS } from './gradient.js';

const OPTIONS = { iconId: '0198e09b-a810-7000-8000-000000000001', provenanceId: '0198e09b-a810-7000-8000-000000000002', name: 'g' };

function load(body: string, strict = false): ReturnType<typeof prepareSvgImportSync> {
  let index = 0;
  return prepareSvgImportSync(new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${body}</svg>`),
    { ...OPTIONS, strict, nextNodeId: () => `0198e09b-a810-7000-8000-${(0x100 + ++index).toString(16).padStart(12, '0')}` });
}

function failure(body: string, strict = false): ImportError {
  try { load(body, strict); } catch (error) { return error as ImportError; }
  throw new Error('expected the import to fail');
}

function fills(result: ReturnType<typeof load>): unknown[] {
  return result.icon.nodes.map(node => 'fill' in node ? node.fill : undefined);
}

/** The user's logo: two `color(srgb-linear …)` stops. */
const LOGO = '<defs><linearGradient id="logo" x1="0" y1="0" x2="1" y2="1">'
  + '<stop offset="0" stop-color="color(srgb-linear .863 .072 .054)"/>'
  + '<stop offset="1" stop-color="color(srgb-linear .956 .468 .082)"/></linearGradient></defs>\n'
  + '<path d="M2 2 H22 V22 Z" fill="url(#logo)"/>\n<path d="M2 4 H20 V20 Z" fill="url(#logo)"/>';

describe('deterministic sRGB transfer', () => {
  it('matches the reference transfer function within quantization for every 8-bit code', () => {
    for (let byte = 0; byte < 256; byte++) {
      const channel = byte / 255;
      // Reference via Math.pow is fine in a test; production code may not use it.
      const reference = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      expect(Math.abs(srgbToLinear(channel) - reference)).toBeLessThan(1e-12);
      expect(linearToSrgbByte(srgbToLinear(channel))).toBe(byte);
    }
    expect(linearToSrgbByte(0)).toBe(0);
    expect(linearToSrgbByte(1)).toBe(255);
  });

  it('parses color(srgb-linear …) and color(srgb …) to sRGB hex and rejects other colour spaces', () => {
    expect(colorHex('color(srgb-linear 1 0 0)')).toBe('#ff0000');
    expect(colorHex('color(srgb-linear 0.2159 0.2159 0.2159)')).toBe('#808080');
    expect(colorHex('color(srgb 0.5 0 100%)')).toBe('#8000ff');
    expect(colorHex('color(srgb-linear 1 1 1 / 0.5)')).toBe('#ffffff80');
    expect(parseColor('color(srgb-linear 2 -1 0.5)')?.linear).toEqual([1, 0, 0.5]);
    expect(colorHex('color(display-p3 1 0 0)')).toBeUndefined();
    expect(colorHex('color(srgb-linear 1 0)')).toBeUndefined();
    expect(colorHex('lab(50% 20 30)')).toBeUndefined();
  });
});

describe('gradient to flat colour (ADR-028)', () => {
  it('averages the reference logo stops in linear light to #f58e4a and reports both paths once', () => {
    const result = load(LOGO);
    expect(fills(result)).toEqual([{ kind: 'color', value: '#f58e4a' }, { kind: 'color', value: '#f58e4a' }]);
    expect(result.conversions).toEqual([
      { code: 'import.converted.gradient-to-flat', element: 'path', attribute: 'fill', line: 2, column: 1, from: 'url(#logo)', to: '#f58e4a' },
      { code: 'import.converted.gradient-to-flat', element: 'path', attribute: 'fill', line: 3, column: 1, from: 'url(#logo)', to: '#f58e4a' },
    ]);
    expect(result.diagnostics).toEqual([{ code: 'import.converted.gradient-to-flat', severity: 'warning',
      message: 'Gradient replaced with flat colour #F58E4A on 2 paths (lines 2, 3): icons use flat colours. The original file is kept in the project.' }]);
    expect(result.provenance.conversions).toEqual(['import.converted.gradient-to-flat']);
  });

  it('uses a single stop as is and weighs stops by the offset spans they cover', () => {
    expect(fills(load('<linearGradient id="a"><stop offset="0.3" stop-color="#336699"/></linearGradient><rect width="4" height="4" fill="url(#a)"/>')))
      .toEqual([{ kind: 'color', value: '#336699' }]);
    // Black covers [0, .75] on its own plus half of the [.75, 1] ramp: 7/8 black, 1/8 white in linear light.
    const ramp = load('<linearGradient id="a"><stop offset="75%" stop-color="black"/><stop offset="1" stop-color="white"/></linearGradient>'
      + '<rect width="4" height="4" fill="url(#a)"/>');
    expect(fills(ramp)).toEqual([{ kind: 'color', value: `#${linearToSrgbByte(0.125).toString(16).repeat(3)}` }]);
    // Offsets are made monotonic, as SVG renders them: blue moves to 0.8, so red covers 80 % and blue 20 %.
    const clamped = load('<radialGradient id="a"><stop offset="0.8" stop-color="red"/><stop offset="0.2" stop-color="blue"/></radialGradient>'
      + '<rect width="4" height="4" stroke="url(&quot;#a&quot;)"/>');
    expect(clamped.icon.nodes[0]).toMatchObject({ stroke: { paint: { kind: 'color', value: '#e7007c' } } });
  });

  it('keeps stop opacity as paint alpha (premultiplied average) and combines it with fill-opacity', () => {
    const half = load('<linearGradient id="a"><stop offset="0" stop-color="red" stop-opacity="0.5"/></linearGradient>'
      + '<rect width="4" height="4" fill="url(#a)" fill-opacity="0.5"/>');
    expect(fills(half)).toEqual([{ kind: 'color', value: '#ff000040' }]);
    expect(half.diagnostics[0]!.message).toContain('flat colour #FF0000 at 50% opacity');
    // A fully transparent stop adds coverage but no colour.
    const fade = load('<linearGradient id="a"><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue" stop-opacity="0"/></linearGradient>'
      + '<rect width="4" height="4" fill="url(#a)"/>');
    expect(fills(fade)).toEqual([{ kind: 'color', value: '#ff000080' }]);
  });

  it('inherits stops through href and xlink:href within the document and rejects loops', () => {
    const inherited = load('<linearGradient id="base"><stop offset="0" stop-color="#00ff00"/></linearGradient>'
      + '<radialGradient id="mid" href="#base"/><linearGradient id="top" xlink:href="#mid" xmlns:xlink="http://www.w3.org/1999/xlink"/>'
      + '<rect width="4" height="4" fill="url(#top)"/>');
    expect(fills(inherited)).toEqual([{ kind: 'color', value: '#00ff00' }]);
    const cycle = failure('<linearGradient id="a" href="#b"/><linearGradient id="b" href="#a"/><rect width="4" height="4" fill="url(#a)"/>');
    expect(cycle).toMatchObject({ message: 'import.gradient-reference-invalid', line: 1 });
    expect(failure('<linearGradient id="a" href="#a"/><rect width="4" height="4" fill="url(#a)"/>').message).toBe('import.gradient-reference-invalid');
    expect(failure('<linearGradient id="a" href="#r"/><rect id="r" width="4" height="4" fill="url(#a)"/>').message)
      .toBe('import.gradient-reference-invalid');
    expect(failure('<linearGradient id="a" href="other.svg#b"/><rect width="4" height="4" fill="url(#a)"/>').message).toBe('import.reference-invalid');
  });

  it('paints a gradient without stops as none, and rejects too many stops', () => {
    const empty = load('<linearGradient id="a"/><rect width="4" height="4" fill="url(#a)"/>');
    expect(fills(empty)).toEqual([{ kind: 'none' }]);
    expect(empty.diagnostics[0]!.message).toContain('no paint (the gradient has no colour stops)');
    const many = `<linearGradient id="a">${'<stop offset="0" stop-color="red"/>'.repeat(MAX_GRADIENT_STOPS + 1)}</linearGradient>`;
    expect(failure(`${many}<rect width="4" height="4" fill="url(#a)"/>`).message).toBe('import.gradient-stop-limit');
    expect(() => load(`<linearGradient id="a">${'<stop offset="0" stop-color="red"/>'.repeat(MAX_GRADIENT_STOPS)}</linearGradient>`
      + '<rect width="4" height="4" fill="url(#a)"/>')).not.toThrow();
  });

  it('removes gradient definitions, including unused ones, and inherits a converted group fill', () => {
    const result = load('<defs><linearGradient id="unused"><stop stop-color="red"/></linearGradient>'
      + '<linearGradient id="a"><stop stop-color="#123456"/></linearGradient></defs><g fill="url(#a)"><rect width="4" height="4"/></g>');
    expect(result.icon.nodes).toHaveLength(1);
    expect(result.icon.nodes[0]).toMatchObject({ type: 'group', children: [{ type: 'rect', fill: { kind: 'color', value: '#123456' } }] });
    expect(result.diagnostics[0]!.message).toContain('on 1 group (line 1)');
  });

  it('drops render-neutral attributes (also in style) and reports them collapsed per attribute', () => {
    const result = load('\n<rect width="4" height="4" pointer-events="none"/>\n<rect width="4" height="4" style="pointer-events: none; cursor: pointer"/>');
    expect(result.icon.nodes).toHaveLength(2);
    expect(result.conversions.map(item => [item.code, item.attribute, item.line])).toEqual([
      ['import.dropped.attribute', 'pointer-events', 2], ['import.dropped.attribute', 'pointer-events', 3], ['import.dropped.attribute', 'cursor', 3]]);
    expect(result.diagnostics.map(item => item.message)).toEqual([
      'Removed the "pointer-events" attribute from 2 rectangles (lines 2, 3): it does not change how the icon looks.',
      'Removed the "cursor" attribute from 1 rectangle (line 3): it does not change how the icon looks.']);
    expect(result.diagnostics.every(item => item.severity === 'info')).toBe(true);
    expect(result.provenance.conversions).toBeUndefined();
  });

  it('strict mode keeps the old rejections for gradients and render-neutral attributes', () => {
    const gradient = failure(LOGO, true);
    expect(gradient.message).toBe('import.element-unsupported');
    expect(gradient.detail.items?.map(item => item.name)).toEqual(['linearGradient', 'fill', 'fill']);
    expect(describeImportError(gradient)).toContain('Strict import rejects gradients');
    const fill = failure('<rect width="4" height="4" fill="url(#logo)"/>', true);
    expect(fill.detail).toMatchObject({ value: 'paint-reference', ref: 'logo' });
    expect(failure('<rect width="4" height="4" pointer-events="none"/>', true))
      .toMatchObject({ message: 'import.attribute-unsupported', detail: { attribute: 'pointer-events' } });
  });

  it('is deterministic and leaves every security rejection in place', () => {
    expect(load(LOGO)).toEqual(load(LOGO));
    expect(failure('<linearGradient id="a"><stop stop-color="red"/><script/></linearGradient><rect fill="url(#a)"/>').message)
      .toBe('import.element-unsupported');
    expect(failure('<linearGradient id="a"><stop stop-color="red" onclick="x()"/></linearGradient><rect fill="url(#a)"/>').detail.attribute)
      .toBe('onclick');
    expect(failure('<linearGradient id="a" href="javascript:alert(1)"/><rect fill="url(#a)"/>').message).toBe('import.url-unsupported');
    expect(failure('<use href="#a"/><linearGradient id="a"><stop stop-color="red"/></linearGradient>').message).toBe('import.reference-invalid');
    expect(failure('<stop stop-color="red"/>').message).toBe('import.element-unsupported');
    expect(failure('<mask id="m"/><rect fill="red" mask="url(#m)"/>').message).toBe('import.mask-unsupported');
  });
});

describe('value-level wording for rejected values', () => {
  it.each([
    ['<rect id="x" width="4" height="4"/><path d="M0 0 L1 1" stroke="url(#x)"/>', 'paint-reference-target',
      'The "stroke" attribute on <path> is allowed, but its value stroke="url(#x)" points to a <rect>, not a gradient'],
    ['<path d="M0 0 L1 1" fill="url(#nowhere)"/>', 'paint-reference-missing',
      'its value fill="url(#nowhere)" points to "#nowhere", which does not exist in this file'],
    ['<path d="M0 0 L1 1" fill="url(other.svg#g)"/>', 'external-url', 'refers to another file or a web address'],
    ['<path d="M0 0 L1 1" fill="url(data:image/png;base64,AAAA)"/>', 'data-url', 'its value fill="data:…" is a data: URL'],
    ['<path d="M0 0 L1 1" fill="javascript:alert(1)"/>', 'javascript-url', 'its value fill="…" is a JavaScript URL'],
    ['<path d="M0 0 L1 1" fill="url(#g) red"/>', 'url', 'is not a plain gradient reference'],
    ['<path d="M0 0 L1 1" fill="lab(50% 20 30)"/>', 'colour-syntax', 'its value uses a colour syntax IconForge does not read'],
    ['<linearGradient id="a"><stop stop-color="currentColor"/></linearGradient><path d="M0 0 L1 1" fill="url(#a)"/>', 'colour-syntax',
      'The "stop-color" attribute on <stop> is allowed'],
  ])('%s → %s', (body, value, text) => {
    const error = failure(body);
    expect(error.detail.value).toBe(value);
    expect(describeImportError(error)).toContain(text);
  });

  it('shows a reference id only when it is a short plain identifier', () => {
    const long = 'a'.repeat(41);
    const error = failure(`<path d="M0 0 L1 1" fill="url(#${long})"/>`);
    expect(error.detail.ref).toBeUndefined();
    expect(describeImportError(error)).toContain('fill="url(…)" points to its target');
    const odd = failure('<path d="M0 0 L1 1" fill="url(#&#x202E;evil)"/>');
    expect(odd.detail.ref).toBeUndefined();
    expect(describeImportError(odd)).not.toContain('evil');
  });
});
