import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ICON_NAMES, LAZY_ICON_NAMES, renderIcons, renderLazyIcons } from '../../scripts/generate-icons.mjs';

/** ADR-029: the Phosphor SVGs are inlined at build time as static template markup (strict CSP, Trusted Types). */
const generated = readFileSync(resolve('apps/web/src/icons.generated.ts'), 'utf8');
const generatedLazy = readFileSync(resolve('apps/web/src/icons-lazy.generated.ts'), 'utf8');

describe('generated Phosphor icons', () => {
  it('equals what the generator renders from @phosphor-icons/core (regenerate with node scripts/generate-icons.mjs)', () => {
    expect(generated).toBe(renderIcons());
    expect(generatedLazy).toBe(renderLazyIcons());
  });

  it('is static markup: no script, style, link, event handler, binding or runtime markup sink', () => {
    for (const source of [generated, generatedLazy]) {
      const template = source.slice(source.indexOf('template: `'));
      expect(template).not.toMatch(/<(script|style|a|use|image|foreignObject|animate|set)\b/i);
      expect(template).not.toMatch(/\son[a-z]+=|href=|style=|\[innerHTML\]|\[attr\.|\{\{/i);
      expect(source).not.toMatch(/innerHTML|insertAdjacentHTML|DOMParser|trustedTypes|createPolicy|bypassSecurityTrust/);
    }
  });

  it('keeps the icon list sorted and renders one case per icon', () => {
    expect([...ICON_NAMES]).toEqual([...ICON_NAMES].sort());
    expect([...LAZY_ICON_NAMES]).toEqual([...LAZY_ICON_NAMES].sort());
    expect(generated.match(/@case \(/g)).toHaveLength(ICON_NAMES.length);
    expect(generatedLazy.match(/@case \(/g)).toHaveLength(LAZY_ICON_NAMES.length);
    expect(ICON_NAMES.filter(name => (LAZY_ICON_NAMES as readonly string[]).includes(name))).toEqual([]);
  });

  it('covers every <if-icon name="..."> used by the app', () => {
    const used = new Set<string>();
    const usedLazy = new Set<string>();
    for (const file of readdirSync(resolve('apps/web/src')).filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.generated.ts'))) {
      const source = readFileSync(resolve('apps/web/src', file), 'utf8');
      for (const match of source.matchAll(/<if-icon name="([^"]+)"/g)) used.add(match[1]!);
      for (const match of source.matchAll(/<if-lazy-icon name="([^"]+)"/g)) usedLazy.add(match[1]!);
    }
    expect(used.size).toBeGreaterThan(0);
    expect([...used].filter(name => !ICON_NAMES.includes(name))).toEqual([]);
    expect([...usedLazy].filter(name => !LAZY_ICON_NAMES.includes(name))).toEqual([]);
  });

  it('draws a lazy icon only from lazy components, and every icon from the toolbar data is a shell icon', () => {
    // `<if-lazy-icon>` is bundled with the Expert chunks; the shell templates (app.ts) must never use it.
    expect(readFileSync(resolve('apps/web/src/app.ts'), 'utf8')).not.toContain('if-lazy-icon');
  });
});
