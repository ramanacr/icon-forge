import { describe, expect, it } from 'vitest';
import { ImportError, sanitizeName } from './errors.js';
import { describeImportError, importFailure, importMessage } from './messages.js';
import { prepareSvgImportSync } from './node.js';
import { parseSvgAst } from './safe-ast.js';

function failure(source: string, strict = false): ImportError {
  try { parseSvgAst(source, {}, { strict }); } catch (error) { return error as ImportError; }
  throw new Error('expected the import to fail');
}

describe('named import errors', () => {
  it('names the element and its position, never an attribute value', () => {
    const error = failure('<svg viewBox="0 0 24 24">\n  <rect width="2" height="2" fill="#ff0000"/>\n  <blink x="top-secret"/></svg>');
    expect(error).toMatchObject({ message: 'import.element-unsupported', line: 3, column: 3 });
    expect(error.detail.element).toBe('blink');
    expect(JSON.stringify(error.detail)).not.toContain('top-secret');
    expect(describeImportError(error)).toBe('<blink> is not allowed in icons. Remove it, or replace it with plain shapes and paths. (line 3, column 3)');
  });

  it('names the element and the attribute for an unsupported attribute without leaking the value', () => {
    const error = failure('<svg viewBox="0 0 24 24"><rect width="2" height="2" data-secret="hunter2"/></svg>');
    expect(error.detail).toMatchObject({ element: 'rect', attribute: 'data-secret' });
    expect(describeImportError(error)).toContain('The "data-secret" attribute on <rect> is not supported');
    expect(describeImportError(error)).not.toContain('hunter2');
  });

  it.each(['linearGradient', 'radialGradient'])('gives the flat-colour hint for <%s> under strict import', name => {
    const error = failure(`<svg viewBox="0 0 24 24"><defs><${name} id="g"><stop offset="0" stop-color="red"/></${name}></defs>`
      + '<path d="M0 0 L2 2" fill="url(#g)"/></svg>', true);
    expect(error.message).toBe('import.element-unsupported');
    expect(error.detail.element).toBe(name);
    const text = describeImportError(error)!;
    expect(text).toContain(`<${name}>`);
    expect(text).toContain('icons use flat colours');
    expect(text).toContain('replace it with a single fill colour');
    // The <stop> children are not reported separately; the fill reference is reported as a second item.
    expect(error.detail.items?.map(item => item.name)).toEqual([name, 'fill']);
    expect(text).toContain('Also unsupported: "fill" on <path>');
  });

  it('gives the flat-colour hint for <pattern>', () => {
    const error = failure('<svg viewBox="0 0 24 24"><defs><pattern id="p" width="2" height="2"><rect width="1" height="1"/></pattern></defs></svg>');
    expect(describeImportError(error)).toMatch(/<pattern>.*flat colours.*single fill colour/);
  });

  it('keeps the mask and filter codes and names them', () => {
    const mask = failure('<svg viewBox="0 0 24 24"><mask id="m"/></svg>');
    expect(mask.message).toBe('import.mask-unsupported');
    expect(describeImportError(mask)).toContain('<mask>');
    const filter = failure('<svg viewBox="0 0 24 24"><rect width="2" height="2" filter="url(#f)"/></svg>');
    expect(filter.message).toBe('import.filter-unsupported');
    expect(describeImportError(filter)).toContain('"filter" attribute on <rect>');
  });

  it('reports every unsupported item in one file, in document order, with a cap', () => {
    const error = failure('<svg viewBox="0 0 24 24"><linearGradient id="a"/>\n<filter id="f"/><rect width="1" height="1" onclick="x()" class="a"/><radialGradient id="b"/></svg>', true);
    expect(error.message).toBe('import.element-unsupported');
    expect(error.detail.items?.map(item => `${item.kind}:${item.name}`)).toEqual([
      'element:linearGradient', 'element:filter', 'attribute:onclick', 'attribute:class', 'element:radialGradient']);
    expect(error.detail.total).toBe(5);
    const many = failure(`<svg viewBox="0 0 24 24">${'<blink/>'.repeat(40)}</svg>`);
    expect(many.detail.items).toHaveLength(20);
    expect(describeImportError(many)).toMatch(/and \d+ more\./);
  });

  it('reports an unsupported item ahead of a later malformed number', () => {
    const error = failure('<svg viewBox="0 0 24 24"><blink/><rect width="oops" height="2"/></svg>');
    expect(error.message).toBe('import.element-unsupported');
    expect(error.line).toBe(1);
  });

  it('still throws a lone hard failure unchanged', () => {
    expect(failure('<svg viewBox="0 0 24 24"><rect width="oops" height="2"/></svg>')).toMatchObject({ message: 'import.number-invalid', line: 1 });
  });

  it('names an extension namespace such as Inkscape', () => {
    let error: ImportError | undefined;
    try {
      parseSvgAst('<svg xmlns="http://www.w3.org/2000/svg" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"><sodipodi:namedview id="v"/></svg>');
    } catch (caught) { error = caught as ImportError; }
    expect(error?.message).toBe('import.namespace');
    expect(describeImportError(error)).toContain('<sodipodi:namedview>');
    expect(describeImportError(error)).toContain('Export as plain SVG');
  });

  it('names attributes rejected by the canonicalizer, with a position', () => {
    const bytes = new TextEncoder().encode('<svg viewBox="0 0 24 24">\n<rect width="2" height="2" cx="3"/></svg>');
    let error: ImportError | undefined;
    try { prepareSvgImportSync(bytes, { iconId: crypto.randomUUID(), provenanceId: crypto.randomUUID(), name: 'x' }); }
    catch (caught) { error = caught as ImportError; }
    expect(error).toMatchObject({ message: 'import.attribute-unsupported', line: 2 });
    expect(error?.detail).toMatchObject({ element: 'rect', attribute: 'cx' });
  });

  it('sanitizes names: control, bidi and zero-width characters are stripped and the length is capped', () => {
    expect(sanitizeName('a‮b​c\u0000d\u001b[31me⁦f')).toBe('abcd[31mef');
    expect(sanitizeName(`x${'y'.repeat(100)}`)).toHaveLength(49);
    expect(sanitizeName('a b c')).toBe('abc');
    const error = new ImportError('import.attribute-unsupported', 1, 1, { element: 'rect‮', attribute: `bad\u0007${'z'.repeat(80)}` });
    expect(error.detail.element).toBe('rect');
    expect(error.detail.attribute!.length).toBeLessThanOrEqual(49);
    expect(describeImportError(error)).not.toMatch(/[\u0000-\u001f‪-‮]/);
  });

  it('turns a failure into an error with the stable code and the friendly message', () => {
    const converted = importFailure(failure('<svg viewBox="0 0 24 24"><blink/></svg>')) as Error & { code: string };
    expect(converted.code).toBe('import.element-unsupported');
    expect(converted.message).toContain('<blink>');
    const other = new Error('boom');
    expect(importFailure(other)).toBe(other);
    expect(describeImportError(other)).toBeUndefined();
  });

  it('has a friendly message for plain code-only failures and a safe fallback for unknown codes', () => {
    expect(describeImportError(new TypeError('import.source-limit'))).toContain('too large');
    expect(importMessage('import.nonsense-code')).toBe('The SVG could not be imported (import.nonsense-code).');
  });
});
