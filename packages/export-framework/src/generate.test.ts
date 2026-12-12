import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { generateFrameworkPackages, pascalName, type FrameworkIconInput, type FrameworkPackageOptions } from './generate.js';
import { parseCanonicalSvg } from './svg-tree.js';

const home = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" role="img"><title>Home &amp; garden</title>'
  + '<g transform="matrix(1 0 0 1 2 0)"><path d="M3 10L12 3L21 10Z" fill="none" stroke="currentColor" stroke-width="1.75"'
  + ' stroke-linecap="round" stroke-linejoin="round" stroke-miterlimit="4" fill-rule="nonzero"/></g>'
  + '<rect x="9" y="14" width="6" height="7" rx="0" ry="0" fill="currentColor"/></svg>\n';
const dot = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" aria-hidden="true"><ellipse cx="8" cy="8" rx="3" ry="3" fill="currentColor"/></svg>\n';

const icons: FrameworkIconInput[] = [
  { name: 'home', svg: home, accessibility: { kind: 'informative', label: 'Home & garden' } },
  { name: 'dot-small', svg: dot, accessibility: { kind: 'decorative' } },
];
const options: FrameworkPackageOptions = { frameworks: ['react', 'vue', 'angular', 'web-component'], packageName: '@acme/icons', version: '1.2.0', elementPrefix: 'acme' };
const text = (value: string | Uint8Array | undefined): string => typeof value === 'string' ? value : new TextDecoder().decode(value);

const scratch = mkdtempSync(join(tmpdir(), 'iconforge-framework-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Writes one framework package plus a stub runtime module (react/vue) and imports its index. */
async function load(framework: string, stub: Record<string, string>): Promise<Record<string, unknown>> {
  const out = generateFrameworkPackages(icons, options);
  const root = join(scratch, `${framework}-${Math.random().toString(36).slice(2)}`);
  for (const [path, content] of Object.entries(out)) {
    if (!path.startsWith(`${framework}/`)) continue;
    const file = join(root, path.slice(framework.length + 1));
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, content);
  }
  for (const [name, source] of Object.entries(stub)) {
    mkdirSync(join(root, 'node_modules', name), { recursive: true });
    writeFileSync(join(root, 'node_modules', name, 'package.json'), JSON.stringify({ name, type: 'module', main: 'index.js' }));
    writeFileSync(join(root, 'node_modules', name, 'index.js'), source);
  }
  return import(/* @vite-ignore */ pathToFileURL(join(root, 'index.js')).href) as Promise<Record<string, unknown>>;
}

describe('canonical SVG reader', () => {
  it('reads the serializer output and drops the title', () => {
    const tree = parseCanonicalSvg(home);
    expect(tree.viewBox).toBe('0 0 24 24');
    expect(tree.children.map(node => node.tag)).toEqual(['g', 'rect']);
    expect(tree.children[0]!.children[0]!.attrs[0]).toEqual(['d', 'M3 10L12 3L21 10Z']);
  });

  it('reads lines, whose attribute names contain digits', () => {
    const tree = parseCanonicalSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true"><line x1="4" y1="4" x2="20" y2="20" stroke="currentColor"/></svg>\n');
    expect(tree.children[0]!.attrs).toEqual([['x1', '4'], ['y1', '4'], ['x2', '20'], ['y2', '20'], ['stroke', 'currentColor']]);
    expect(() => parseCanonicalSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><line z9="1"/></svg>')).toThrow('framework.svg-invalid');
  });

  it.each([
    ['script', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script/></svg>'],
    ['event handler', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect onclick="x"/></svg>'],
    ['href', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><use href="#a"/></svg>'],
    ['text node', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">hi<rect/></svg>'],
    ['trailing content', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"></svg><svg>'],
    ['unknown entity', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect fill="&nbsp;"/></svg>'],
    ['wrong namespace', '<svg xmlns="http://example.com" viewBox="0 0 24 24"></svg>'],
    ['duplicate attribute', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="1" x="2"/></svg>'],
    ['unclosed group', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g><rect/></svg>'],
  ])('rejects %s', (_, svg) => {
    expect(() => parseCanonicalSvg(svg)).toThrow('framework.svg-invalid');
  });
});

describe('framework package generator', () => {
  it('writes the same bytes for the same input, in icon-name order, with licences in every package', () => {
    const shared = { 'LICENSES.txt': 'MIT\n', 'ATTRIBUTIONS.md': '# Attributions\n' };
    const first = generateFrameworkPackages(icons, options, shared);
    expect(generateFrameworkPackages([...icons].reverse(), options, shared)).toEqual(first);
    for (const framework of ['react', 'vue', 'angular', 'web-component']) {
      expect(first[`${framework}/LICENSES.txt`]).toBe('MIT\n');
      expect(first[`${framework}/README.md`]).toContain('## Component API');
    }
    expect(Object.keys(first).filter(path => path.startsWith('react/'))).toEqual([
      'react/runtime.js', 'react/runtime.d.ts', 'react/icons/dot-small.js', 'react/icons/dot-small.d.ts', 'react/icons/home.js',
      'react/icons/home.d.ts', 'react/index.js', 'react/index.d.ts', 'react/package.json', 'react/README.md',
      'react/LICENSES.txt', 'react/ATTRIBUTIONS.md',
    ]);
    const pkg = JSON.parse(text(first['react/package.json'])) as Record<string, unknown>;
    expect(pkg).toMatchObject({ name: '@acme/icons-react', version: '1.2.0', sideEffects: false, peerDependencies: { react: '>=18' } });
    expect(JSON.parse(text(first['vue/package.json']))).toMatchObject({ name: '@acme/icons-vue' });
    expect(JSON.parse(text(first['web-component/package.json']))).toMatchObject({ name: '@acme/icons-elements' });
    expect(JSON.parse(text(first['angular/package.json']))).toMatchObject({ name: '@acme/icons-angular' });
  });

  it('renders an interactive icon hidden, like a decorative one, and explains where its control name goes', () => {
    const interactive = generateFrameworkPackages([{ name: 'close', svg: dot, accessibility: { kind: 'interactive', label: 'Close' } }], options);
    const decorative = generateFrameworkPackages([{ name: 'close', svg: dot, accessibility: { kind: 'decorative' } }], options);
    expect(Object.keys(interactive)).toEqual(Object.keys(decorative));
    for (const path of Object.keys(interactive)) expect(text(interactive[path])).toBe(text(decorative[path]));
    expect(text(interactive['react/README.md'])).toContain('controlLabels');
  });

  it('only writes the frameworks asked for', () => {
    const out = generateFrameworkPackages(icons, { ...options, frameworks: ['vue'] });
    expect(new Set(Object.keys(out).map(path => path.split('/')[0]))).toEqual(new Set(['vue']));
  });

  it('rejects bad options, names and clashes', () => {
    expect(() => generateFrameworkPackages(icons, { ...options, frameworks: [] })).toThrow('framework.options-invalid');
    expect(() => generateFrameworkPackages(icons, { ...options, frameworks: ['svelte' as never] })).toThrow('framework.options-invalid');
    expect(() => generateFrameworkPackages(icons, { ...options, packageName: 'Acme Icons' })).toThrow('framework.package-name-invalid');
    expect(() => generateFrameworkPackages(icons, { ...options, version: 'v1' })).toThrow('framework.version-invalid');
    expect(() => generateFrameworkPackages(icons, { ...options, elementPrefix: 'Acme-' })).toThrow('framework.prefix-invalid');
    expect(() => generateFrameworkPackages([], options)).toThrow('framework.empty');
    expect(() => generateFrameworkPackages([{ ...icons[0]!, name: 'Home' }], options)).toThrow('framework.name-invalid');
    expect(() => generateFrameworkPackages([{ ...icons[1]!, name: 'a-1b' }, { ...icons[1]!, name: 'a1b' }], options)).toThrow('framework.name-collision');
    expect(pascalName('2fa-key')).toBe('2faKey');
  });

  it('React components set the accessible name, size and React prop names', async () => {
    const react = `export const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children });
export const forwardRef = render => ({ render });`;
    const module = await load('react', { react });
    type Element = { type: string; props: Record<string, unknown>; children: Element[] };
    const render = (component: unknown, props: Record<string, unknown>): Element =>
      (component as { render(props: unknown, ref: unknown): Element }).render(props, 'ref');
    const informative = render(module.IconHome, {});
    expect(informative.type).toBe('svg');
    expect(informative.props).toMatchObject({ viewBox: '0 0 24 24', width: '1em', height: '1em', role: 'img', 'aria-label': 'Home & garden', focusable: 'false', ref: 'ref' });
    expect(informative.children[0]!.children[0]!.props).toMatchObject({ strokeWidth: '1.75', strokeLinecap: 'round', fillRule: 'nonzero' });
    const hidden = render(module.IconHome, { label: '', size: 32, className: 'x' });
    expect(hidden.props).toMatchObject({ 'aria-hidden': 'true', width: 32, className: 'x' });
    expect(hidden.props).not.toHaveProperty('role');
    const decorative = render(module.IconDotSmall, {});
    expect(decorative.props['aria-hidden']).toBe('true');
    expect(render(module.IconDotSmall, { label: 'Status' }).props).toMatchObject({ role: 'img', 'aria-label': 'Status' });
  });

  it('Vue components declare label and size props and render the same markup', async () => {
    const vue = `export const defineComponent = options => options;
export const h = (type, props, children) => ({ type, props: props ?? {}, children: children ?? [] });`;
    const module = await load('vue', { vue });
    type Element = { type: string; props: Record<string, unknown>; children: Element[] };
    type Definition = { name: string; props: Record<string, { default: unknown }>; setup(props: unknown): () => Element };
    const home = module.IconHome as Definition;
    expect(home.name).toBe('IconHome');
    expect(home.props.label!.default).toBe('Home & garden');
    expect((module.IconDotSmall as Definition).props.label!.default).toBeNull();
    const tree = home.setup({ label: 'Home & garden', size: '1em' })();
    expect(tree.props).toMatchObject({ role: 'img', 'aria-label': 'Home & garden', viewBox: '0 0 24 24' });
    expect(tree.children[0]!.children[0]!.props).toMatchObject({ 'stroke-width': '1.75' });
    expect(home.setup({ label: null, size: 20 })().props).toMatchObject({ 'aria-hidden': 'true', width: 20 });
  });

  it('Angular components use signal inputs, a static template and the element prefix', () => {
    const out = generateFrameworkPackages(icons, options);
    const component = text(out['angular/src/lib/icons/home.component.ts']);
    expect(component).toContain("selector: 'acme-icon-home'");
    expect(component).toContain('readonly label = input<string | null>("Home & garden");');
    expect(component).toContain('<svg:path d="M3 10L12 3L21 10Z"');
    expect(component).not.toMatch(/innerHTML|bypassSecurity/);
    expect(text(out['angular/src/public-api.ts'])).toBe("export { IconDotSmall } from './lib/icons/dot-small.component';\nexport { IconHome } from './lib/icons/home.component';\n");
  });

  it('Web Components build the SVG with DOM calls under the prefixed tag', () => {
    const out = generateFrameworkPackages(icons, options);
    const runtime = text(out['web-component/runtime.js']);
    expect(runtime).toContain('createElementNS');
    expect(runtime).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
    expect(text(out['web-component/icons/home.js'])).toContain('export const tagName = "acme-icon-home";');
    expect(text(out['web-component/index.js'])).toContain('export function defineAllIcons(registry)');
  });
});
