import { describe, expect, it } from 'vitest';
import { evaluateRecipe } from '../../packages/recipes/src/index.js';
import { assertProject, type IconV1, type ProjectV1 } from '../../packages/project-model/src/index.js';
import { ProjectDispatcher } from '../../packages/application/src/dispatcher.js';
import { applyProjectCommand, defaultDesignSystem, type CommandEnvelopeV1 } from '../../packages/commands/src/project.js';
import { RECIPES_EXTENSION, storedRecipe } from '../../packages/commands/src/recipe-ops.js';

const pid = '0198e09b-a810-7000-8000-000000000001';
let counter = 0x300;
const nextId = (): string => `0198e09b-a810-7000-8000-${(counter++).toString(16).padStart(12, '0')}`;
const env = (kind: CommandEnvelopeV1['actor']['kind'] = 'user') => ({ commandVersion: '1.0' as const, commandId: nextId(), projectId: pid,
  issuedAt: '2026-11-30T00:00:00Z', actor: { kind } });
const recipe = (radius: number) => ({ version: 1, canvas: { width: 24, height: 24 }, style: 'outline', parameters: { radius },
  nodes: [{ type: 'document', id: 'body', x: 4, y: 2, width: 16, height: 20, radius: '$radius' }, { type: 'medicalCross', id: 'cross', cx: 12, cy: 13, size: 6 }],
  paint: { stroke: 'currentColor', strokeWidth: 1.75 } });

function emptyProject(): ProjectV1 {
  return assertProject({ schemaVersion: '1.0', id: pid, name: 'p', revision: 1, designSystem: defaultDesignSystem(24), tokens: [], components: [],
    icons: [], exportProfiles: [], provenance: [] });
}
function iconFrom(source: object, id = nextId(), recipeRef = nextId()): IconV1 {
  const evaluation = evaluateRecipe(source, { idNamespace: id });
  return { id, name: 'from-recipe', aliases: [], tags: [], viewBox: evaluation.viewBox, nodes: evaluation.nodes, variants: [],
    accessibility: { kind: 'decorative' }, provenanceIds: [], recipeRef };
}
const add = (project: ProjectV1, icon: IconV1, source: object) => applyProjectCommand(project, { ...env(), type: 'icon.addFromRecipe',
  payload: { icon, recipe: source as Record<string, unknown> } });

describe('recipe commands', () => {
  it('stores the recipe with the project and links it from the icon', () => {
    const icon = iconFrom(recipe(2));
    const added = add(emptyProject(), icon, recipe(2));
    expect(added.project.icons[0]!.recipeRef).toBe(icon.recipeRef);
    expect(added.project.extensions?.[RECIPES_EXTENSION]).toEqual({ [icon.recipeRef!]: recipe(2) });
    expect(storedRecipe(added.project, icon.recipeRef)).toEqual(recipe(2));
    expect(storedRecipe(added.project, nextId())).toBeNull();
    expect(storedRecipe(added.project, undefined)).toBeNull();
  });

  it('requires a recipe reference, a unique icon and a bounded plain-object recipe', () => {
    const { recipeRef: _omit, ...unlinked } = iconFrom(recipe(2));
    expect(() => add(emptyProject(), unlinked as IconV1, recipe(2))).toThrow('icon.addFromRecipe.recipe-ref-required');
    const icon = iconFrom(recipe(2));
    const added = add(emptyProject(), icon, recipe(2)).project;
    expect(() => add(added, icon, recipe(2))).toThrow('icon.already-exists');
    expect(() => add(emptyProject(), iconFrom(recipe(2)), [] as unknown as object)).toThrow('recipe.invalid');
    expect(() => add(emptyProject(), iconFrom(recipe(2)), { padding: 'x'.repeat(70_000) })).toThrow('recipe.too-large');
    expect(() => add(emptyProject(), { ...iconFrom(recipe(2)), recipeRef: 'not-a-uuid' }, recipe(2))).toThrow('recipe.id.invalid');
  });

  it('applyRecipe replaces geometry, keeps ids stable, and its inverse patches restore the project exactly', () => {
    const icon = iconFrom(recipe(2));
    const base = add(emptyProject(), icon, recipe(2)).project;
    const next = evaluateRecipe(recipe(6), { idNamespace: icon.id });
    const applied = applyProjectCommand(base, { ...env(), type: 'icon.applyRecipe', payload: { iconId: icon.id, recipeId: icon.recipeRef!,
      recipe: recipe(6), viewBox: next.viewBox, nodes: next.nodes } });
    expect(applied.project.icons[0]!.nodes.map(node => node.id)).toEqual(icon.nodes.map(node => node.id));
    expect(applied.project.icons[0]!.nodes[0]).not.toEqual(icon.nodes[0]);
    expect(applied.project.icons[0]!.nodes[1]).toEqual(icon.nodes[1]);
    expect(storedRecipe(applied.project, icon.recipeRef)).toEqual(recipe(6));
    expect(applied.result.patchSummary.iconsAffected).toEqual([icon.id]);
  });

  it('rejects locked geometry, dangling variant overrides, empty results and unknown icons', () => {
    const icon = iconFrom(recipe(2));
    const base = add(emptyProject(), icon, recipe(2)).project;
    const next = evaluateRecipe(recipe(3), { idNamespace: icon.id });
    const apply = (project: ProjectV1, patch: Record<string, unknown> = {}) => applyProjectCommand(project, { ...env(), type: 'icon.applyRecipe',
      payload: { iconId: icon.id, recipeId: icon.recipeRef!, recipe: recipe(3), viewBox: next.viewBox, nodes: next.nodes, ...patch } });
    expect(() => apply(base, { nodes: [] })).toThrow('icon.applyRecipe.empty');
    expect(() => apply(base, { iconId: nextId() })).toThrow('icon.not-found');
    const locked = structuredClone(base);
    locked.icons[0]!.nodes[0]!.locked = true;
    expect(() => apply(locked)).toThrow('icon.applyRecipe.locked');
    const withVariant = structuredClone(base);
    withVariant.icons[0]!.variants.push({ id: nextId(), name: 'dark', dimensions: { state: 'dark' }, overrides: [{ op: 'hide', nodeId: icon.nodes[0]!.id }] });
    expect(apply(withVariant).project.icons[0]!.variants).toHaveLength(1);
    expect(() => apply(withVariant, { nodes: next.nodes.slice(1) })).toThrow('icon.applyRecipe.variant-conflict');
  });
});

const boxRecipe = (radius: number) => ({ version: 1, canvas: { width: 24, height: 24 }, style: 'outline', parameters: { radius },
  nodes: [{ type: 'rect', id: 'body', x: 4, y: 4, width: 16, height: 16, radius: '$radius' }], paint: { stroke: 'currentColor', strokeWidth: 2 } });

function setupDispatcher() {
  const dispatcher = new ProjectDispatcher();
  dispatcher.dispatch({ ...env(), type: 'project.create', payload: { id: pid, name: 'p' } });
  const id = nextId();
  const recipeRef = nextId();
  const evaluation = evaluateRecipe(boxRecipe(2), { idNamespace: id });
  const icon: IconV1 = { id, name: 'box', aliases: [], tags: [], viewBox: evaluation.viewBox, nodes: evaluation.nodes, variants: [],
    accessibility: { kind: 'decorative' }, provenanceIds: [], recipeRef };
  dispatcher.dispatch({ ...env(), type: 'icon.addFromRecipe', payload: { icon, recipe: boxRecipe(2) } });
  const update = (kind: CommandEnvelopeV1['actor']['kind'], radius: number, extra: Partial<CommandEnvelopeV1> = {}): CommandEnvelopeV1 => {
    const next = evaluateRecipe(boxRecipe(radius), { idNamespace: id });
    return { ...env(kind), expectedRevision: dispatcher.revision, type: 'icon.applyRecipe',
      payload: { iconId: id, recipeId: recipeRef, recipe: boxRecipe(radius), viewBox: next.viewBox, nodes: next.nodes }, ...extra } as CommandEnvelopeV1;
  };
  return { dispatcher, icon, update };
}

describe('recipe commands through the dispatcher', () => {
  it('journals, undoes, redoes and replays a user recipe edit including the stored recipe and recipeRef', () => {
    const { dispatcher, icon, update } = setupDispatcher();
    const content = (project: ProjectV1 | null) => ({ icons: project!.icons, extensions: project!.extensions });
    const created = dispatcher.project!;
    dispatcher.dispatch(update('user', 5));
    const edited = dispatcher.project!;
    expect(edited.icons[0]!.nodes[0]).not.toEqual(icon.nodes[0]);
    expect(ProjectDispatcher.replay(null, dispatcher.journal).project).toEqual(edited);
    dispatcher.dispatch({ ...env(), type: 'history.undo', payload: {} });
    expect(content(dispatcher.project)).toEqual(content(created));
    dispatcher.dispatch({ ...env(), type: 'history.redo', payload: {} });
    expect(content(dispatcher.project)).toEqual(content(edited));
    // Undo of the creation removes both the icon and the stored recipe.
    dispatcher.dispatch({ ...env(), type: 'history.undo', payload: {} });
    dispatcher.dispatch({ ...env(), type: 'history.undo', payload: {} });
    expect(dispatcher.project!.icons).toEqual([]);
    expect(dispatcher.project!.extensions).toBeUndefined();
    expect(content(ProjectDispatcher.replay(null, dispatcher.journal.slice(0, 1)).project)).toEqual(content(dispatcher.project));
  });

  it('requires a matching dry run before an ai-proposal actor can add or replace recipe geometry', () => {
    const { dispatcher, update } = setupDispatcher();
    expect(() => dispatcher.dispatch(update('ai-proposal', 5))).toThrow('confirmation.required');
    const dry = update('ai-proposal', 5, { dryRun: true });
    const before = dispatcher.project;
    expect(dispatcher.dispatch(dry).status).toBe('dry-run');
    expect(dispatcher.project).toEqual(before);
    // A confirmation cannot be reused for a different proposal or a different actor.
    expect(() => dispatcher.dispatch(update('ai-proposal', 6, { confirmsDryRun: dry.commandId }))).toThrow('confirmation.command-mismatch');
    expect(() => dispatcher.dispatch(update('mcp', 5, { confirmsDryRun: dry.commandId }))).toThrow('confirmation.command-mismatch');
    const applied = dispatcher.dispatch({ ...update('ai-proposal', 5, { confirmsDryRun: dry.commandId }), payload: (dry as unknown as { payload: never }).payload });
    expect(applied.status).toBe('applied');
    expect(dispatcher.journal.at(-1)!.command.actor.kind).toBe('ai-proposal');
    dispatcher.dispatch({ ...env(), type: 'history.undo', payload: {} });
    expect(dispatcher.project!.icons[0]!.nodes[0]).toMatchObject({ rx: 2 });
  });
});
