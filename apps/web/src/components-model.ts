import { canonicalJson, instantiateComponentNodes, resolveVariantNodes, type ComponentV1, type IconV1, type ParamValueV1, type ProjectV1,
  type SceneNodeV1, type VariantOverrideV1, type VariantV1 } from '@iconforge/project-model';

/** Pure helpers behind the Components and Variants docks (SC §4). Nothing here touches the document or the journal. */
export type ComponentParameter = ComponentV1['parameters'][number];
export type ComponentBinding = NonNullable<ComponentV1['bindings']>[number];
export type BindingField = ComponentBinding['field'];

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function slugName(raw: string, what = 'Name'): string {
  const name = raw.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (name.length > 64 || !SLUG.test(name)) throw new TypeError(`${what} must use letters, numbers and hyphens`);
  return name;
}

export function walkNodes(nodes: readonly SceneNodeV1[], visit: (node: SceneNodeV1, depth: number) => void, depth = 0): void {
  for (const node of nodes) {
    visit(node, depth);
    if (node.type === 'group') walkNodes(node.children, visit, depth + 1);
  }
}

/** Deep copy with a fresh id for every node (component bodies need ids that are unique in the project). */
export function cloneWithFreshIds(nodes: readonly SceneNodeV1[], newId: () => string): SceneNodeV1[] {
  return nodes.map(node => {
    const copy = structuredClone(node);
    copy.id = newId();
    if (copy.type === 'group') copy.children = cloneWithFreshIds(copy.children, newId);
    return copy;
  });
}

const KIND_LABEL: Record<SceneNodeV1['type'], string> = { rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', path: 'Path',
  polyline: 'Polyline', group: 'Group', instance: 'Instance' };

/** Binding targets inside a component, in scene order, with a readable label (names win, then kind and ordinal). */
export function bindableNodes(component: Pick<ComponentV1, 'nodes'>): { id: string; label: string; node: SceneNodeV1 }[] {
  const counts = new Map<string, number>();
  const found: { id: string; label: string; node: SceneNodeV1 }[] = [];
  walkNodes(component.nodes, node => {
    const base = node.name ?? KIND_LABEL[node.type];
    const next = (counts.get(base) ?? 0) + 1;
    counts.set(base, next);
    found.push({ id: node.id, label: `${base} ${next}`, node });
  });
  return found;
}

/** Fields a node can bind for a parameter type. Numbers bind stroke width and radii, booleans bind visibility. */
export function bindingFields(node: SceneNodeV1, type: ComponentParameter['type']): BindingField[] {
  if (type === 'boolean') return ['visible'];
  if (type !== 'number') return [];
  const fields: BindingField[] = [];
  if ('stroke' in node && node.stroke) fields.push('stroke.width');
  if (node.type === 'rect' || node.type === 'ellipse') fields.push('rx', 'ry');
  return fields;
}

export const FIELD_LABEL: Record<BindingField, string> = { 'stroke.width': 'Stroke width', rx: 'Corner radius X', ry: 'Corner radius Y', visible: 'Visibility' };

export function unboundParameters(component: ComponentV1): string[] {
  return component.parameters.filter(parameter => !component.bindings?.some(binding => binding.parameter === parameter.name))
    .map(parameter => parameter.name);
}

/** Target fields still free for a node (each target field may be bound once). */
export function freeFields(component: ComponentV1, nodeId: string, node: SceneNodeV1, type: ComponentParameter['type']): BindingField[] {
  return bindingFields(node, type).filter(field => !component.bindings?.some(binding => binding.nodeId === nodeId && binding.field === field));
}

export function addParameter(component: ComponentV1, parameter: ComponentParameter, binding: Omit<ComponentBinding, 'parameter'>): ComponentV1 {
  const name = parameter.name.trim();
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(name)) throw new TypeError('Parameter names start with a letter and use letters, numbers, - or _ (32 characters at most)');
  if (component.parameters.some(candidate => candidate.name === name)) throw new TypeError('A parameter with that name already exists');
  const target = bindableNodes(component).find(item => item.id === binding.nodeId);
  if (!target || !freeFields(component, binding.nodeId, target.node, parameter.type).includes(binding.field)) throw new TypeError('That target cannot take this parameter');
  return { ...component, parameters: [...component.parameters, { ...parameter, name }],
    bindings: [...(component.bindings ?? []), { ...binding, parameter: name }] };
}

export function removeParameter(component: ComponentV1, name: string): ComponentV1 {
  return { ...component, parameters: component.parameters.filter(parameter => parameter.name !== name),
    bindings: (component.bindings ?? []).filter(binding => binding.parameter !== name) };
}

export function setParameterDefault(component: ComponentV1, name: string, value: ParamValueV1): ComponentV1 {
  return { ...component, parameters: component.parameters.map(parameter => parameter.name === name ? { ...parameter, default: value } : parameter) };
}

export function addBinding(component: ComponentV1, binding: ComponentBinding): ComponentV1 {
  const parameter = component.parameters.find(candidate => candidate.name === binding.parameter);
  const target = bindableNodes(component).find(item => item.id === binding.nodeId);
  if (!parameter || !target || !freeFields(component, binding.nodeId, target.node, parameter.type).includes(binding.field)) {
    throw new TypeError('That target cannot take this parameter');
  }
  return { ...component, bindings: [...(component.bindings ?? []), binding] };
}

/** Removing a parameter's last binding would leave it unbound (a render error), so that is refused. */
export function removeBinding(component: ComponentV1, binding: ComponentBinding): ComponentV1 {
  const rest = (component.bindings ?? []).filter(candidate => !(candidate.parameter === binding.parameter
    && candidate.nodeId === binding.nodeId && candidate.field === binding.field));
  if (!rest.some(candidate => candidate.parameter === binding.parameter)) {
    throw new TypeError('A parameter needs at least one binding. Remove the parameter instead.');
  }
  return { ...component, bindings: rest };
}

export function parseArgument(parameter: ComponentParameter, raw: string | boolean): ParamValueV1 {
  if (parameter.type === 'boolean') return raw === true || raw === 'true';
  const value = Number(raw);
  if (typeof raw === 'string' && !raw.trim() || !Number.isFinite(value)) throw new TypeError(`${parameter.name}: enter a number`);
  if (parameter.min !== undefined && value < parameter.min) throw new TypeError(`${parameter.name}: at least ${parameter.min}`);
  if (parameter.max !== undefined && value > parameter.max) throw new TypeError(`${parameter.name}: at most ${parameter.max}`);
  return Math.round(value * 1000) / 1000;
}

export function instancesOf(project: ProjectV1, componentId: string): { iconId: string; node: Extract<SceneNodeV1, { type: 'instance' }> }[] {
  const found: { iconId: string; node: Extract<SceneNodeV1, { type: 'instance' }> }[] = [];
  const visit = (iconId: string) => (node: SceneNodeV1): void => { if (node.type === 'instance' && node.componentId === componentId) found.push({ iconId, node }); };
  for (const icon of project.icons) {
    walkNodes(icon.nodes, visit(icon.id));
    for (const variant of icon.variants) for (const override of variant.overrides) if (override.op === 'replaceNode') walkNodes([override.node], visit(icon.id));
  }
  for (const component of project.components) walkNodes(component.nodes, visit(component.id));
  return found;
}

/**
 * Throws the render error (for example `svg.instance.argument.invalid-geometry`) if any instance of `component` would
 * fail to resolve, so an edit that would break the canvas or export is refused before it is journalled.
 */
export function assertComponentRenders(project: ProjectV1, component: ComponentV1): void {
  const candidate: ProjectV1 = { ...project, components: project.components.map(existing => existing.id === component.id ? component : existing) };
  for (const { node } of instancesOf(candidate, component.id)) instantiateComponentNodes(candidate, node);
}

export function componentMessage(error: unknown): string {
  const code = error instanceof Error ? error.message : String(error);
  const known: Record<string, string> = {
    'svg.instance.parameters-unbound': 'Every parameter needs a binding before the component can be used.',
    'svg.instance.argument.invalid-geometry': 'A value would make the geometry invalid (for example a radius larger than half the shape).',
    'component.in-use': 'This component is placed in an icon. Remove its instances first.',
    'Component argument invalid': 'An instance holds an argument that no longer fits the parameter limits.',
    'Component argument unknown': 'An instance still holds an argument for a parameter that was removed.',
  };
  return known[code] ?? code;
}

/**
 * Variant overrides after editing `nodeId` to `after`. A `replaceNode` override must carry fresh ids (ids are unique per
 * project) and later overrides cannot target the original id, so every edit of a node is folded into exactly one
 * `replaceNode` for it (appended last, which also lets a replaced group's snapshot include earlier child edits).
 * An edit that restores the base node drops the override.
 */
export function overridesForEdit(icon: IconV1, overrides: VariantOverrideV1[], nodeId: string, after: SceneNodeV1, newId: () => string): VariantOverrideV1[] {
  const base = findNode(icon.nodes, nodeId);
  if (!base) throw new TypeError('node.not-found');
  const others = overrides.filter(override => override.nodeId !== nodeId);
  if (canonicalJson(base) === canonicalJson(after)) return others;
  return [...others, { op: 'replaceNode', nodeId, node: cloneWithFreshIds([after], newId)[0]! }];
}

export function findNode(nodes: readonly SceneNodeV1[], id: string): SceneNodeV1 | null {
  let found: SceneNodeV1 | null = null;
  walkNodes(nodes, node => { if (node.id === id) found = node; });
  return found;
}

/**
 * The scene a variant shows, with each replaced node given back its original id so selection and the canvas address
 * variant layers exactly like base layers. Display and editing only; export resolves with `resolveVariantNodes`.
 */
export function variantScene(icon: IconV1, variantId: string | null): SceneNodeV1[] {
  const variant = variantId ? icon.variants.find(candidate => candidate.id === variantId) : undefined;
  const nodes = resolveVariantNodes(icon, variant?.id);
  for (const override of variant?.overrides ?? []) {
    if (override.op === 'replaceNode') walkNodes(nodes, node => { if (node.id === override.node.id) node.id = override.nodeId; });
  }
  return nodes;
}

export function variantLabel(variant: Pick<VariantV1, 'name' | 'dimensions' | 'opticalMaster'>): string {
  const { style, size, state } = variant.dimensions;
  return [variant.name, style, size === undefined ? undefined : `${size}px${variant.opticalMaster ? ' master' : ''}`, state].filter(Boolean).join(' · ');
}

export function overrideSummary(variant: VariantV1, icon: IconV1): { nodeId: string; label: string; ops: string }[] {
  const byNode = new Map<string, string[]>();
  for (const override of variant.overrides) byNode.set(override.nodeId, [...(byNode.get(override.nodeId) ?? []),
    override.op === 'replaceNode' ? 'edited' : override.op]);
  const labels = new Map(bindableNodes(icon).map(item => [item.id, item.label]));
  return [...byNode].map(([nodeId, ops]) => ({ nodeId, label: labels.get(nodeId) ?? 'Layer', ops: ops.join(', ') }));
}
