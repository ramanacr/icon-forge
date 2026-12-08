import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ICON_NAMES, renderIcons } from '../../scripts/generate-icons.mjs';

/** ADR-029: the Phosphor SVGs are inlined at build time as static template markup (strict CSP, Trusted Types). */
const generated = readFileSync(resolve('apps/web/src/icons.generated.ts'), 'utf8');

describe('generated Phosphor icons', () => {
  it('equals what the generator renders from @phosphor-icons/core (regenerate with node scripts/generate-icons.mjs)', () => {
    expect(generated).toBe(renderIcons());
  });

  it('is static markup: no script, style, link, event handler, binding or runtime markup sink', () => {
    const template = generated.slice(generated.indexOf('template: `'));
    expect(template).not.toMatch(/<(script|style|a|use|image|foreignObject|animate|set)\b/i);
    expect(template).not.toMatch(/\son[a-z]+=|href=|style=|\[innerHTML\]|\[attr\.|\{\{/i);
    expect(generated).not.toMatch(/innerHTML|insertAdjacentHTML|DOMParser|trustedTypes|createPolicy|bypassSecurityTrust/);
  });

  it('keeps the icon list sorted and renders one case per icon', () => {
    expect([...ICON_NAMES]).toEqual([...ICON_NAMES].sort());
    expect(generated.match(/@case \(/g)).toHaveLength(ICON_NAMES.length);
  });

  it('covers every <if-icon name="..."> used by the app', () => {
    const used = new Set<string>();
    for (const file of readdirSync(resolve('apps/web/src')).filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts') && name !== 'icons.generated.ts')) {
      for (const match of readFileSync(resolve('apps/web/src', file), 'utf8').matchAll(/<if-icon name="([^"]+)"/g)) used.add(match[1]!);
    }
    expect(used.size).toBeGreaterThan(0);
    expect([...used].filter(name => !ICON_NAMES.includes(name))).toEqual([]);
  });
});
