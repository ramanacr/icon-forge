import type { IconV1, SceneNodeV1 } from '@iconforge/project-model';

/** Why the live SVG editor cannot represent this icon without losing information, or null when it can. */
export function sourceUnavailableReason(icon: IconV1): string | null {
  if (icon.variants.length) return 'This icon has variants, which the SVG text cannot express. Remove them to edit the source.';
  const walk = (nodes: readonly SceneNodeV1[]): string | null => {
    for (const node of nodes) {
      if (node.type === 'instance') return 'This icon uses components, which the SVG text cannot express.';
      if (!node.visible) return 'This icon has hidden layers, which the SVG text would drop. Show or delete them first.';
      if (node.type === 'group') { const nested = walk(node.children); if (nested) return nested; }
    }
    return null;
  };
  return walk(icon.nodes);
}

/** Carry layer names, locks and roles over to nodes whose id was kept by a `data-if-id` hint. */
export function reconcileNodes(previous: readonly SceneNodeV1[], next: readonly SceneNodeV1[]): SceneNodeV1[] {
  const byId = new Map<string, SceneNodeV1>();
  const index = (nodes: readonly SceneNodeV1[]): void => {
    for (const node of nodes) { byId.set(node.id, node); if (node.type === 'group') index(node.children); }
  };
  index(previous);
  const merge = (node: SceneNodeV1): SceneNodeV1 => {
    const old = byId.get(node.id);
    const children = node.type === 'group' ? { children: node.children.map(merge) } : {};
    if (!old) return { ...node, ...children } as SceneNodeV1;
    return { ...node, ...children, locked: old.locked,
      ...(node.name === undefined && old.name !== undefined ? { name: old.name } : {}),
      ...(node.role === undefined && old.role !== undefined ? { role: old.role } : {}) } as SceneNodeV1;
  };
  return next.map(merge);
}

export function nodeIdList(nodes: readonly SceneNodeV1[]): string[] {
  return nodes.flatMap(node => [node.id, ...(node.type === 'group' ? nodeIdList(node.children) : [])]);
}

/** Offset of a 1-based line and column in `text`, clamped to the text. */
export function sourceOffset(text: string, line: number, column: number): number {
  let offset = 0;
  for (let current = 1; current < line; current++) {
    const next = text.indexOf('\n', offset);
    if (next < 0) return text.length;
    offset = next + 1;
  }
  return Math.min(text.length, offset + Math.max(0, column - 1));
}

const MESSAGES: Record<string, string> = {
  'import.attribute-unsupported': 'This attribute is not allowed in icons.',
  'import.element-unsupported': 'This element is not allowed in icons.',
  'import.viewbox-invalid': 'The root needs a valid viewBox such as "0 0 24 24".',
  'import.url-unsupported': 'Links and external references are not allowed.',
  'import.paint-unsupported': 'This colour or paint is not supported.',
  'import.source-limit': 'The source is too large.',
  'import.timeout': 'Parsing took too long.',
};
export function sourceMessage(code: string): string { return MESSAGES[code] ?? 'The source could not be imported.'; }
