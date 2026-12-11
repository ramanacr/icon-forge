import type { SceneNodeV1, TracedFromV1 } from './types.js';

/** Layer names of a multi-colour trace (ADR-030, T3): "Colour 1 #1f6feb", one per colour of `tracedFrom.options.palette`, bottom layer first. */
export function tracedLayerNames(tracedFrom: TracedFromV1 | undefined): string[] {
  const palette = tracedFrom?.options.mode === 'colors' ? tracedFrom.options.palette : undefined;
  if (typeof palette !== 'string' || palette === '') return [];
  return palette.split(',').map((color, index) => `Colour ${index + 1} ${color}`);
}

/**
 * Name the top-level nodes of a freshly imported traced icon after their colours. Applies only when there is exactly one node per colour
 * (the importer keeps one path per `<path>`); otherwise the nodes are returned untouched.
 */
export function nameTracedLayers(nodes: readonly SceneNodeV1[], tracedFrom: TracedFromV1 | undefined): SceneNodeV1[] {
  const names = tracedLayerNames(tracedFrom);
  return names.length > 0 && names.length === nodes.length ? nodes.map((node, index) => ({ ...node, name: names[index]! })) : [...nodes];
}
