import { assertProject, canonicalJson, type IconV1, type ProjectV1, type SceneNodeV1, type UUID } from '@iconforge/project-model';
import type { HandlerResult, StructuralPatch } from './project.js';

/** Project extension key holding recipe documents by `IconV1.recipeRef` (ICON_RECIPE; the document is data, never code). */
export const RECIPES_EXTENSION = 'iconforge.recipes';
/** Upper bound for a journalled recipe document. */
export const MAX_RECIPE_BYTES = 64 * 1024;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The recipe a project stores for `recipeId`, as untrusted data (the editor re-validates it with the recipe schema). */
export function storedRecipe(project: ProjectV1, recipeId: UUID | undefined): unknown {
  if (recipeId === undefined) return null;
  const store = project.extensions?.[RECIPES_EXTENSION];
  return store !== null && typeof store === 'object' && !Array.isArray(store) && Object.hasOwn(store, recipeId)
    ? (store as Record<string, unknown>)[recipeId] : null;
}

function checkedRecipe(recipe: unknown, recipeId: UUID): Record<string, unknown> {
  if (typeof recipeId !== 'string' || !UUID_PATTERN.test(recipeId)) throw new TypeError('recipe.id.invalid');
  if (recipe === null || typeof recipe !== 'object' || Array.isArray(recipe)) throw new TypeError('recipe.invalid');
  if (canonicalJson(recipe).length > MAX_RECIPE_BYTES) throw new TypeError('recipe.too-large');
  return structuredClone(recipe as Record<string, unknown>);
}

function extensionsWith(project: ProjectV1, recipeId: UUID, recipe: Record<string, unknown>): { next: NonNullable<ProjectV1['extensions']>; patch: StructuralPatch } {
  const existing = project.extensions;
  const store = existing?.[RECIPES_EXTENSION];
  const recipes: Record<string, unknown> = store !== null && typeof store === 'object' && !Array.isArray(store)
    ? { ...(store as Record<string, unknown>) } : {};
  recipes[recipeId] = recipe;
  const next = { ...(existing ?? {}), [RECIPES_EXTENSION]: recipes };
  return { next, patch: existing === undefined ? { op: 'insert', path: ['extensions'], value: next }
    : { op: 'replace', path: ['extensions'], before: existing, after: next } };
}

function invert(patch: StructuralPatch): StructuralPatch {
  if (patch.op === 'replace') return { op: 'replace', path: patch.path, before: patch.after, after: patch.before };
  return { op: patch.op === 'insert' ? 'remove' : 'insert', path: patch.path, value: patch.value };
}

function nodeIds(nodes: readonly SceneNodeV1[], into = new Set<string>()): Set<string> {
  for (const node of nodes) {
    into.add(node.id);
    if (node.type === 'group') nodeIds(node.children, into);
  }
  return into;
}

export type RecipeCommand =
  | { type: 'icon.addFromRecipe'; payload: { icon: IconV1; recipe: Record<string, unknown> } }
  /**
   * Replace an icon's geometry with a recipe's evaluation. `viewBox` and `nodes` are the pure, quantized evaluator output
   * (`evaluateRecipe`, carried like the engine output of `node.boolean`); the handler checks them as project data.
   */
  | { type: 'icon.applyRecipe'; payload: { iconId: UUID; recipeId: UUID; recipe: Record<string, unknown>; viewBox: IconV1['viewBox']; nodes: SceneNodeV1[] } };

export function recipeEdit(project: ProjectV1, command: { commandId: UUID; dryRun?: boolean } & RecipeCommand): HandlerResult {
  const status = command.dryRun ? 'dry-run' as const : 'applied' as const;
  if (command.type === 'icon.addFromRecipe') {
    const icon = structuredClone(command.payload.icon);
    if (icon.recipeRef === undefined) throw new TypeError('icon.addFromRecipe.recipe-ref-required');
    if (project.icons.some(candidate => candidate.id === icon.id)) throw new TypeError('icon.already-exists');
    const recipe = checkedRecipe(command.payload.recipe, icon.recipeRef);
    const { next: extensions, patch: extensionsPatch } = extensionsWith(project, icon.recipeRef, recipe);
    const path = ['icons', String(project.icons.length)];
    const patches: StructuralPatch[] = [{ op: 'insert', path, value: icon }, extensionsPatch];
    const next = assertProject({ ...project, icons: [...project.icons, icon], extensions, revision: project.revision + 1 });
    return { project: next, patches, inversePatches: patches.map(invert).reverse(),
      result: { commandId: command.commandId, status, revision: next.revision, changedIds: [icon.id],
        patchSummary: { added: 1, updated: 0, removed: 0, iconsAffected: [icon.id] }, diagnostics: [] } };
  }
  const { iconId, recipeId } = command.payload;
  const index = project.icons.findIndex(icon => icon.id === iconId);
  if (index < 0) throw new TypeError('icon.not-found');
  const icon = project.icons[index]!;
  const recipe = checkedRecipe(command.payload.recipe, recipeId);
  if (command.payload.nodes.length === 0) throw new TypeError('icon.applyRecipe.empty');
  if (nodeIds(icon.nodes).size > 0 && icon.nodes.some(function locked(node: SceneNodeV1): boolean {
    return node.locked || node.type === 'group' && node.children.some(locked);
  })) throw new TypeError('icon.applyRecipe.locked');
  const nodes = structuredClone(command.payload.nodes);
  const kept = nodeIds(nodes);
  if (icon.variants.some(variant => variant.overrides.some(override => !kept.has(override.nodeId)))) {
    throw new TypeError('icon.applyRecipe.variant-conflict');
  }
  const patches: StructuralPatch[] = [];
  const base = ['icons', String(index)];
  for (let position = icon.nodes.length - 1; position >= 0; position--) {
    patches.push({ op: 'remove', path: [...base, 'nodes', String(position)], value: icon.nodes[position]! });
  }
  nodes.forEach((node, position) => patches.push({ op: 'insert', path: [...base, 'nodes', String(position)], value: node }));
  const viewBox = structuredClone(command.payload.viewBox);
  if (canonicalJson(viewBox) !== canonicalJson(icon.viewBox)) {
    patches.push({ op: 'replace', path: [...base, 'viewBox'], before: icon.viewBox, after: viewBox });
  }
  if (icon.recipeRef === undefined) patches.push({ op: 'insert', path: [...base, 'recipeRef'], value: recipeId });
  else if (icon.recipeRef !== recipeId) patches.push({ op: 'replace', path: [...base, 'recipeRef'], before: icon.recipeRef, after: recipeId });
  const { next: extensions, patch: extensionsPatch } = extensionsWith(project, recipeId, recipe);
  patches.push(extensionsPatch);
  const icons = structuredClone(project.icons);
  icons[index] = { ...icon, viewBox, nodes, recipeRef: recipeId };
  const next = assertProject({ ...project, icons, extensions, revision: project.revision + 1 });
  return { project: next, patches, inversePatches: patches.map(invert).reverse(),
    result: { commandId: command.commandId, status, revision: next.revision, changedIds: [iconId],
      patchSummary: { added: nodes.length, updated: 1, removed: icon.nodes.length, iconsAffected: [iconId] }, diagnostics: [] } };
}
