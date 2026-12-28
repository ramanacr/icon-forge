import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const posix = (path: string): string => path.replaceAll('\\', '/');

/**
 * WU-37 / SEC "Imported content is never inserted into the live DOM" and CSP/Trusted Types: the product source contains
 * none of the injection sinks, and the few URL-valued template bindings are reviewed and pinned. A new sink or binding
 * fails here and needs a conscious review (and a line in docs/SECURITY_VERIFICATION.md).
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = posix(join(dir, name));
    if (name === 'node_modules' || name === 'dist') return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|html)$/.test(name) && !/\.(test|spec)\.ts$|\.d\.ts$/.test(name) ? [path] : [];
  });
}
const files = [...sources('apps/web/src'), ...readdirSync('packages').flatMap(name => sources(posix(join('packages', name, 'src'))).filter(() => name !== 'outline-wasm'))]
  .filter(path => !path.startsWith('apps/web/src/starter-library.data'));
const text = new Map(files.map(path => [path, readFileSync(path, 'utf8')]));

describe('no DOM or script injection sinks in shipped sources', () => {
  const sinks: [string, RegExp][] = [
    ['innerHTML / outerHTML', /\b(?:innerHTML|outerHTML)\b/], ['insertAdjacentHTML', /insertAdjacentHTML/], ['document.write', /document\s*\.\s*write(?:ln)?\s*\(/],
    ['eval / Function constructor', /(?<![\w.$])eval\s*\(|new\s+Function\s*\(|(?<![\w.$])Function\s*\(\s*['"`]/], ['string timers', /set(?:Timeout|Interval)\s*\(\s*['"`]/],
    ['Angular sanitizer bypass', /bypassSecurityTrust/], ['srcdoc / iframe', /srcdoc|<iframe/i], ['inline event-handler attributes', /setAttribute\(\s*['"`]on[a-z]+['"`]/i],
    ['javascript: URL', /javascript:/i], ['DOMParser on untrusted markup', /new\s+DOMParser|createContextualFragment/], ['postMessage with wildcard origin', /postMessage\([^)]*['"`]\*['"`]\s*\)/],
  ];
  for (const [label, pattern] of sinks) {
    it(`has no ${label}`, () => {
      const hits = [...text].filter(([, source]) => pattern.test(source)).map(([path]) => path);
      expect(hits).toEqual([]);
    });
  }

  it('binds URLs only to the reviewed image previews (app-created blob/data URLs, never project strings)', () => {
    const bindings = [...text].flatMap(([path, source]) => [...source.matchAll(/\[(?:attr\.)?(?:src|href|srcset|xlink:href|action|formaction)\]\s*=\s*"([^"]+)"/g)]
      .map(match => `${path}: ${match[1]}`)).sort();
    expect(bindings).toEqual([
      'apps/web/src/app.ts: icon.after',
      'apps/web/src/app.ts: icon.before',
      'apps/web/src/app.ts: sample.source',
      'apps/web/src/draw-previews.ts: icon.src',
      'apps/web/src/draw-previews.ts: icon.src',
      'apps/web/src/draw-previews.ts: sample.current.src',
      'apps/web/src/draw-previews.ts: sample.current.src',
      'apps/web/src/draw-screen.ts: pictureUrl()',
      'apps/web/src/draw-tiles.ts: tile.src',
      'apps/web/src/font-lab.ts: glyph.sourceUrl',
      'apps/web/src/recipe-panel.ts: shot.url',
      'apps/web/src/set-overview.ts: item.preview',
      'apps/web/src/trace-dialog.ts: fileUrl()',
    ]);
    // Each of those values is produced by this app from the canonical model: an SVG data URI or a blob URL.
    const app = text.get('apps/web/src/app.ts')!;
    expect(app).toMatch(/data:image\/svg\+xml/);
    expect(text.get('apps/web/src/draw-tiles-model.ts')!).toMatch(/data:image\/svg\+xml/);
  });

  it('keeps remote origins out of the product code (local-first: nothing is fetched from third parties)', () => {
    const remote = [...text].flatMap(([path, source]) => [...source.matchAll(/https?:\/\/(?!www\.w3\.org|localhost|127\.0\.0\.1|example\.|json-schema\.org|iconforge\.|github\.com\/|spdx\.org|docs\.oasis-open\.org|creativecommons\.org|opensource\.org)[a-z0-9.-]+/gi)]
      .map(match => `${path}: ${match[0]}`));
    expect(remote).toEqual([]);
    for (const [path, source] of text) {
      if (path.startsWith('apps/web/src')) expect(source, path).not.toMatch(/\bfetch\(\s*['"`]https?:/);
    }
  });
});

describe('built shell ships no inline script and no third-party origin', () => {
  it('index.html has only same-origin module scripts and no inline handlers', () => {
    let html: string;
    try { html = readFileSync('dist/web/browser/index.html', 'utf8'); } catch { return; } // build output is optional for the unit run
    for (const script of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      expect(script[1], 'scripts load from this origin').toMatch(/\bsrc="[^":]+"/);
      expect(script[2]!.trim(), 'no inline script body').toBe('');
    }
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/(?:src|href)="(?:https?:)?\/\//i);
  });
});
