import { parseCanonicalSvg, type SvgNode, type SvgRoot } from './svg-tree.js';

/**
 * Framework packages (COMPILER_EXPORTS "Framework packages", post-V1): React, Vue, Angular and Web Component sources
 * generated from compiled SVG output. Every package has the same component API:
 * - `label`: the accessible name. When it is set, the SVG gets `role="img"` and `aria-label`; when it is empty, the SVG
 *   is `aria-hidden`. Informative icons default `label` to the icon's label; decorative icons default to none.
 * - `size`: width and height (default `1em`, so the icon follows the surrounding font size); token colours are `currentColor`.
 * One module per icon with side-effect-free exports, so bundlers keep only the icons an app imports. Output is plain
 * text in a fixed order, so the same input always produces the same bytes.
 */
export const FRAMEWORKS = ['react', 'vue', 'angular', 'web-component'] as const;
export type Framework = typeof FRAMEWORKS[number];

export interface FrameworkIconInput {
  /** Kebab-case icon slug, unique within the set (an icon variant is `<icon>-<variant>`). */
  name: string;
  /** Canonical SVG from `@iconforge/export-svg` (currentColor paint, no size attributes, no metadata). */
  svg: string;
  /** As stored on the icon. An interactive icon renders hidden: its control label belongs on the host control. */
  accessibility: { kind: 'decorative' | 'informative'; label?: string } | { kind: 'interactive'; label: string };
}

export interface FrameworkPackageOptions {
  frameworks: Framework[];
  /** npm package name the per-framework names derive from, such as `@acme/icons` -> `@acme/icons-react`. */
  packageName: string;
  /** Semantic version written to every package.json. */
  version: string;
  /** Custom-element and Angular selector prefix, such as `acme` -> `<acme-icon-home>`. */
  elementPrefix: string;
}

export const FRAMEWORK_GENERATOR_VERSION = '0.1.0';

const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/;
const PREFIX = /^[a-z][a-z0-9]*$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** `arrow-left` -> `ArrowLeft`, `2fa-key` -> `2faKey`. */
export function pascalName(slug: string): string {
  return slug.split('-').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join('');
}

interface PreparedIcon {
  slug: string;
  component: string;
  defaultLabel: string | null;
  tree: SvgRoot;
}

function prepare(icons: readonly FrameworkIconInput[]): PreparedIcon[] {
  const seenSlugs = new Set<string>();
  const seenComponents = new Set<string>();
  const prepared = [...icons].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map(icon => {
    if (!SLUG.test(icon.name)) throw new TypeError('framework.name-invalid');
    const component = `Icon${pascalName(icon.name)}`;
    if (seenSlugs.has(icon.name) || seenComponents.has(component)) throw new TypeError('framework.name-collision');
    seenSlugs.add(icon.name);
    seenComponents.add(component);
    const label = icon.accessibility.kind === 'informative' ? (icon.accessibility.label ?? icon.name) : null;
    return { slug: icon.name, component, defaultLabel: label, tree: parseCanonicalSvg(icon.svg) };
  });
  if (!prepared.length) throw new TypeError('framework.empty');
  return prepared;
}

function checkOptions(options: FrameworkPackageOptions): void {
  if (!options.frameworks.length || options.frameworks.some(item => !FRAMEWORKS.includes(item))
    || new Set(options.frameworks).size !== options.frameworks.length) throw new TypeError('framework.options-invalid');
  if (!PACKAGE_NAME.test(options.packageName) || options.packageName.length > 200) throw new TypeError('framework.package-name-invalid');
  if (!SEMVER.test(options.version)) throw new TypeError('framework.version-invalid');
  if (!PREFIX.test(options.elementPrefix)) throw new TypeError('framework.prefix-invalid');
}

const js = (value: unknown): string => JSON.stringify(value);
/** Attribute text for HTML/Angular templates (double-quoted). */
const html = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const camel = (name: string): string => name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** Compact node data shared by the React, Vue and Web Component runtimes: [tag, attrs, children?]. */
type NodeData = [string, Record<string, string>, NodeData[]?];
function nodeData(nodes: SvgNode[], rename: (name: string) => string = name => name): NodeData[] {
  return nodes.map(node => {
    const attrs = Object.fromEntries(node.attrs.map(([name, value]) => [rename(name), value]));
    return node.children.length ? [node.tag, attrs, nodeData(node.children, rename)] : [node.tag, attrs];
  });
}
function markup(nodes: SvgNode[]): string {
  return nodes.map(node => {
    const attrs = node.attrs.map(([name, value]) => ` ${name}="${html(value)}"`).join('');
    return node.tag === 'g' ? `<svg:g${attrs}>${markup(node.children)}</svg:g>` : `<svg:${node.tag}${attrs}/>`;
  }).join('');
}

const README_API = `## Component API

Every icon has the same two properties, and passes any other attribute on to the \`<svg>\` element.

| Property | Default | Effect |
| --- | --- | --- |
| \`label\` | the icon's label for informative icons, none for decorative and interactive icons | Sets \`role="img"\` and \`aria-label\`. With no label the SVG is \`aria-hidden="true"\`. |
| \`size\` | \`1em\` | Width and height. |

Theme-token colours follow the text colour (\`currentColor\`); fixed colours stay as designed.

### Accessibility

- An icon that carries meaning on its own (a status, a standalone image) keeps or sets a \`label\`.
- An icon inside a control that already has a name, such as a button with text or an \`aria-label\`, should have an empty
  \`label\`, so screen readers do not announce it twice.
- An icon next to visible text that says the same thing is decorative: leave \`label\` empty.
- An icon designed as the only content of a control (interactive) renders hidden. Give the control itself the name listed
  for that icon under \`controlLabels\` in the build's \`manifest.json\`, for example \`<button aria-label="Close">\`.
`;

function packageJson(name: string, version: string, extra: Record<string, unknown>): string {
  return json({
    name, version, description: 'Icon components generated by IconForge.', license: 'SEE LICENSE IN LICENSES.txt',
    type: 'module', sideEffects: false, ...extra,
  });
}

function react(icons: PreparedIcon[], options: FrameworkPackageOptions): Record<string, string> {
  const name = `${options.packageName}-react`;
  const files: Record<string, string> = {};
  files['runtime.js'] = `import { createElement } from 'react';

const draw = ([tag, attrs, children]) => createElement(tag, attrs, ...(children ?? []).map(draw));

/** Builds the svg element: accessible name, size and pass-through props (generated by IconForge). */
export function renderIcon(viewBox, nodes, defaultLabel, { label = defaultLabel, size = '1em', ...rest }, ref) {
  const named = typeof label === 'string' && label.length > 0;
  return createElement('svg', {
    xmlns: 'http://www.w3.org/2000/svg', viewBox, width: size, height: size, focusable: 'false',
    ...(named ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' }),
    ...rest, ref,
  }, ...nodes.map(draw));
}
`;
  files['runtime.d.ts'] = `import type { SVGProps } from 'react';

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'ref'> {
  /** Accessible name; empty or null hides the icon from assistive technology. */
  label?: string | null;
  /** Width and height; default \`1em\`. */
  size?: number | string;
}
`;
  for (const icon of icons) {
    files[`icons/${icon.slug}.js`] = `import { forwardRef } from 'react';
import { renderIcon } from '../runtime.js';

const nodes = ${js(nodeData(icon.tree.children, name => (name.startsWith('aria-') ? name : camel(name))))};

export const ${icon.component} = /* @__PURE__ */ forwardRef(function ${icon.component}(props, ref) {
  return renderIcon(${js(icon.tree.viewBox)}, nodes, ${js(icon.defaultLabel)}, props, ref);
});
`;
    files[`icons/${icon.slug}.d.ts`] = `import type { ForwardRefExoticComponent, RefAttributes } from 'react';
import type { IconProps } from '../runtime.js';

export declare const ${icon.component}: ForwardRefExoticComponent<IconProps & RefAttributes<SVGSVGElement>>;
`;
  }
  const reexports = icons.map(icon => `export { ${icon.component} } from './icons/${icon.slug}.js';`).join('\n');
  files['index.js'] = `${reexports}\n`;
  files['index.d.ts'] = `export type { IconProps } from './runtime.js';\n${reexports}\n`;
  files['package.json'] = packageJson(name, options.version, {
    main: './index.js', types: './index.d.ts',
    exports: { '.': { types: './index.d.ts', default: './index.js' }, './icons/*': { types: './icons/*.d.ts', default: './icons/*.js' } },
    peerDependencies: { react: '>=18' },
  });
  files['README.md'] = `# ${name}\n\nReact components for ${icons.length} icons, generated by IconForge.\n\n\`\`\`jsx
import { ${icons[0]!.component} } from '${name}';

<${icons[0]!.component} size={24} />
<button aria-label="Close"><${icons[0]!.component} label="" /></button>
\`\`\`\n\n${README_API}`;
  return files;
}

function vue(icons: PreparedIcon[], options: FrameworkPackageOptions): Record<string, string> {
  const name = `${options.packageName}-vue`;
  const files: Record<string, string> = {};
  files['runtime.js'] = `import { defineComponent, h } from 'vue';

const draw = ([tag, attrs, children]) => h(tag, attrs, (children ?? []).map(draw));

/** Defines one icon component: accessible name, size and attribute fall-through (generated by IconForge). */
export function defineIcon(name, viewBox, nodes, defaultLabel) {
  return defineComponent({
    name,
    props: { label: { type: String, default: defaultLabel }, size: { type: [Number, String], default: '1em' } },
    setup(props) {
      return () => {
        const named = typeof props.label === 'string' && props.label.length > 0;
        return h('svg', {
          xmlns: 'http://www.w3.org/2000/svg', viewBox, width: props.size, height: props.size, focusable: 'false',
          ...(named ? { role: 'img', 'aria-label': props.label } : { 'aria-hidden': 'true' }),
        }, nodes.map(draw));
      };
    },
  });
}
`;
  files['runtime.d.ts'] = `import type { DefineComponent } from 'vue';

export interface IconProps {
  /** Accessible name; empty or null hides the icon from assistive technology. */
  label?: string | null;
  /** Width and height; default \`1em\`. */
  size?: number | string;
}
export type IconComponent = DefineComponent<IconProps>;
`;
  for (const icon of icons) {
    files[`icons/${icon.slug}.js`] = `import { defineIcon } from '../runtime.js';

export const ${icon.component} = /* @__PURE__ */ defineIcon(${js(icon.component)}, ${js(icon.tree.viewBox)}, ${js(nodeData(icon.tree.children))}, ${js(icon.defaultLabel)});
`;
    files[`icons/${icon.slug}.d.ts`] = `import type { IconComponent } from '../runtime.js';

export declare const ${icon.component}: IconComponent;
`;
  }
  const reexports = icons.map(icon => `export { ${icon.component} } from './icons/${icon.slug}.js';`).join('\n');
  files['index.js'] = `${reexports}\n`;
  files['index.d.ts'] = `export type { IconProps, IconComponent } from './runtime.js';\n${reexports}\n`;
  files['package.json'] = packageJson(name, options.version, {
    main: './index.js', types: './index.d.ts',
    exports: { '.': { types: './index.d.ts', default: './index.js' }, './icons/*': { types: './icons/*.d.ts', default: './icons/*.js' } },
    peerDependencies: { vue: '>=3.3' },
  });
  files['README.md'] = `# ${name}\n\nVue 3 components for ${icons.length} icons, generated by IconForge.\n\n\`\`\`vue
<script setup>
import { ${icons[0]!.component} } from '${name}';
</script>

<template>
  <${icons[0]!.component} :size="24" />
  <button aria-label="Close"><${icons[0]!.component} label="" /></button>
</template>
\`\`\`\n\n${README_API}`;
  return files;
}

function webComponents(icons: PreparedIcon[], options: FrameworkPackageOptions): Record<string, string> {
  const name = `${options.packageName}-elements`;
  const files: Record<string, string> = {};
  files['runtime.js'] = `const SVG = 'http://www.w3.org/2000/svg';

function draw(document, [tag, attrs, children]) {
  const element = document.createElementNS(SVG, tag);
  for (const [attr, value] of Object.entries(attrs)) element.setAttribute(attr, value);
  for (const child of children ?? []) element.append(draw(document, child));
  return element;
}

/**
 * Defines one icon custom element (generated by IconForge). The SVG is built with DOM calls, with no HTML parsing, so it
 * works under a Content Security Policy with Trusted Types. Attributes: \`label\` (accessible name; \`label=""\` hides
 * the icon from assistive technology) and \`size\`.
 */
export function defineIcon(tagName, viewBox, nodes, defaultLabel, registry = globalThis.customElements) {
  if (!registry || registry.get(tagName)) return;
  registry.define(tagName, class extends HTMLElement {
    static observedAttributes = ['label', 'size'];
    connectedCallback() { this.render(); }
    attributeChangedCallback() { if (this.isConnected) this.render(); }
    render() {
      const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
      const svg = draw(this.ownerDocument, ['svg', { xmlns: SVG, viewBox, focusable: 'false' }, nodes]);
      const size = this.getAttribute('size') ?? '1em';
      svg.setAttribute('width', size);
      svg.setAttribute('height', size);
      svg.style.display = 'block';
      const label = this.hasAttribute('label') ? this.getAttribute('label') : defaultLabel;
      if (label) { svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label); } else svg.setAttribute('aria-hidden', 'true');
      root.replaceChildren(svg);
      this.style.display ||= 'inline-block';
      this.style.lineHeight ||= '0';
    }
  });
}
`;
  files['runtime.d.ts'] = `export declare function defineIcon(tagName: string, viewBox: string, nodes: unknown[], defaultLabel: string | null, registry?: CustomElementRegistry): void;\n`;
  const defines: string[] = [];
  for (const icon of icons) {
    const tag = `${options.elementPrefix}-icon-${icon.slug}`;
    const define = `define${icon.component}`;
    defines.push(define);
    files[`icons/${icon.slug}.js`] = `import { defineIcon } from '../runtime.js';

export const tagName = ${js(tag)};
/** Registers <${tag}>; safe to call more than once. */
export function ${define}(registry) {
  defineIcon(tagName, ${js(icon.tree.viewBox)}, ${js(nodeData(icon.tree.children))}, ${js(icon.defaultLabel)}, registry);
}
`;
    files[`icons/${icon.slug}.d.ts`] = `export declare const tagName: ${js(tag)};\nexport declare function ${define}(registry?: CustomElementRegistry): void;\n`;
  }
  const reexports = icons.map((icon, index) => `export { ${defines[index]} } from './icons/${icon.slug}.js';`).join('\n');
  const imports = icons.map((icon, index) => `import { ${defines[index]} } from './icons/${icon.slug}.js';`).join('\n');
  files['index.js'] = `${imports}\n\n${reexports}\n\n/** Registers every icon element. */\nexport function defineAllIcons(registry) {\n${defines.map(define => `  ${define}(registry);`).join('\n')}\n}\n`;
  files['index.d.ts'] = `${icons.map((icon, index) => `export declare function ${defines[index]}(registry?: CustomElementRegistry): void;`).join('\n')}\nexport declare function defineAllIcons(registry?: CustomElementRegistry): void;\n`;
  files['package.json'] = packageJson(name, options.version, {
    main: './index.js', types: './index.d.ts',
    exports: { '.': { types: './index.d.ts', default: './index.js' }, './icons/*': { types: './icons/*.d.ts', default: './icons/*.js' } },
  });
  const first = icons[0]!;
  files['README.md'] = `# ${name}\n\nCustom elements for ${icons.length} icons, generated by IconForge. They build their SVG with DOM calls, so they work under a strict Content Security Policy with Trusted Types.\n\n\`\`\`html
<script type="module">
  import { define${first.component} } from '${name}';
  define${first.component}();
</script>

<${options.elementPrefix}-icon-${first.slug} size="24"></${options.elementPrefix}-icon-${first.slug}>
<button aria-label="Close"><${options.elementPrefix}-icon-${first.slug} label=""></${options.elementPrefix}-icon-${first.slug}></button>
\`\`\`\n\nThe elements use the attributes \`label\` and \`size\` described below.\n\n${README_API}`;
  return files;
}

function angular(icons: PreparedIcon[], options: FrameworkPackageOptions): Record<string, string> {
  const name = `${options.packageName}-angular`;
  const files: Record<string, string> = {};
  for (const icon of icons) {
    const selector = `${options.elementPrefix}-icon-${icon.slug}`;
    files[`src/lib/icons/${icon.slug}.component.ts`] = `import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** <${selector}>: generated by IconForge. \`label\` sets the accessible name; an empty label hides the icon. */
@Component({
  selector: '${selector}',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: inline-block; line-height: 0' },
  template: \`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${html(icon.tree.viewBox)}" focusable="false" [attr.width]="size()" [attr.height]="size()" [attr.role]="label() ? 'img' : null" [attr.aria-label]="label() || null" [attr.aria-hidden]="label() ? null : 'true'">${markup(icon.tree.children)}</svg>\`,
})
export class ${icon.component} {
  readonly label = input<string | null>(${js(icon.defaultLabel)});
  readonly size = input<number | string>('1em');
}
`;
  }
  files['src/public-api.ts'] = `${icons.map(icon => `export { ${icon.component} } from './lib/icons/${icon.slug}.component';`).join('\n')}\n`;
  files['ng-package.json'] = json({ $schema: './node_modules/ng-packagr/ng-package.schema.json', lib: { entryFile: 'src/public-api.ts' }, assets: ['LICENSES.txt', 'ATTRIBUTIONS.md', 'README.md'] });
  files['package.json'] = packageJson(name, options.version, { peerDependencies: { '@angular/core': '>=17.1.0' } });
  const first = icons[0]!;
  files['README.md'] = `# ${name}\n\nStandalone Angular components for ${icons.length} icons, generated by IconForge. This folder is a library source: build it with ng-packagr (\`ng build\` in a workspace that lists it as a library), or copy \`src/lib\` into an app.\n\n\`\`\`ts
import { ${first.component} } from '${name}';

@Component({
  imports: [${first.component}],
  template: \`<${options.elementPrefix}-icon-${first.slug} size="24" />
    <button aria-label="Close"><${options.elementPrefix}-icon-${first.slug} label="" /></button>\`,
})
\`\`\`\n\n${README_API}`;
  return files;
}

/**
 * Generate the selected framework packages. Paths are `<framework>/...`; the shared licence files are passed in so
 * every package carries them.
 */
export function generateFrameworkPackages(icons: readonly FrameworkIconInput[], options: FrameworkPackageOptions,
  shared: Record<string, Uint8Array | string> = {}): Record<string, string | Uint8Array> {
  checkOptions(options);
  const prepared = prepare(icons);
  const out: Record<string, string | Uint8Array> = {};
  const generators: Record<Framework, (icons: PreparedIcon[], options: FrameworkPackageOptions) => Record<string, string>> = {
    react, vue, angular, 'web-component': webComponents,
  };
  for (const framework of FRAMEWORKS) {
    if (!options.frameworks.includes(framework)) continue;
    const files = { ...generators[framework](prepared, options), ...shared };
    for (const [path, content] of Object.entries(files)) out[`${framework}/${path}`] = content;
  }
  return out;
}
