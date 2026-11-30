import { canonicalJson } from '@iconforge/project-model';
import { RecipeError, assertRecipe, evaluateRecipe, type RecipeEvaluation } from './evaluate.js';
import type { IconRecipeV1 } from './types.js';

/**
 * AI proposal gateway (ICON_RECIPE "AI contract", ARCHITECTURE "AI boundary", SEC "AI and agent surfaces").
 *
 * A provider is anything that turns a request into text: a configured endpoint, a local model, or a person pasting a
 * reply. The text is untrusted data. `reviewProposal` bounds its size, parses it as JSON (never code), validates it
 * against the recipe schema, evaluates it with the pure quantized evaluator, and diffs it against the current recipe, so
 * invalid proposals are rejected before any preview exists. Nothing here mutates a project: applying is the host's
 * confirmed `ai-proposal` command.
 */
export const PROPOSAL_KIND = 'iconforge.recipe-proposal';
export const MAX_PROPOSAL_BYTES = 64 * 1024;
export const MAX_RATIONALE_CHARS = 500;
export const MAX_INSTRUCTION_CHARS = 1000;

/** Exactly what a provider receives (and what the UI shows before anything is sent): no project data beyond the current recipe. */
export interface ProposalRequest {
  contract: typeof PROPOSAL_KIND;
  instruction: string;
  /** The recipe to modify, or null to propose a new one. Modifications should change parameters or nodes, not canvas. */
  recipe: IconRecipeV1 | null;
}

export interface ProposalProvider {
  readonly id: string;
  readonly label: string;
  /** Resolve with the raw reply text. Providers never see the project and never get a way to change it. */
  propose(request: ProposalRequest, options: { signal: AbortSignal }): Promise<string>;
}

export class ProposalError extends TypeError {
  constructor(readonly code: string, detail: string) { super(`${code}: ${detail}`); }
}

export interface RecipeChange { scope: 'canvas' | 'style' | 'parameter' | 'node' | 'paint'; op: 'added' | 'removed' | 'changed'; id: string; summary: string }
export interface GeometryChange { recipeNodeId: string; nodeId: string; status: 'added' | 'removed' | 'changed' }
export interface ProposalReview {
  recipe: IconRecipeV1;
  rationale: string;
  evaluation: RecipeEvaluation;
  changes: RecipeChange[];
  geometry: GeometryChange[];
}
export interface ReviewContext {
  /** The recipe being modified; null when the proposal creates an icon. */
  current: IconRecipeV1 | null;
  /** Namespace for node ids (the target icon id), so unchanged nodes keep their ids. */
  idNamespace: string;
  /** When set, component references must name one of these project components. */
  componentIds?: readonly string[];
}

const textBytes = (value: string): number => new TextEncoder().encode(value).length;

function plainText(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  // Control and bidirectional-override characters carry no meaning for a reader and can disguise text.
  return value.replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function unfenced(raw: string): string {
  const text = raw.trim();
  const fenced = /^```[a-zA-Z]*\r?\n([\s\S]*?)\r?\n```$/.exec(text);
  return fenced ? fenced[1]! : text;
}

/** Parse the reply: a bare recipe or `{ kind, version: 1, recipe, rationale? }`. Anything else is rejected. */
export function parseProposal(raw: unknown): { recipe: unknown; rationale: string } {
  if (typeof raw !== 'string') throw new ProposalError('proposal.not-text', 'The proposal must be text.');
  if (textBytes(raw) > MAX_PROPOSAL_BYTES) throw new ProposalError('proposal.too-large', `A proposal is limited to ${MAX_PROPOSAL_BYTES / 1024} KiB.`);
  let value: unknown;
  try { value = JSON.parse(unfenced(raw)); }
  catch { throw new ProposalError('proposal.not-json', 'The proposal is not valid JSON. YAML and prose are not accepted.'); }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new ProposalError('proposal.not-object', 'The proposal must be a JSON object.');
  const record = value as Record<string, unknown>;
  if (record.kind === undefined) return { recipe: value, rationale: '' };
  const unknown = Object.keys(record).filter(key => !['kind', 'version', 'recipe', 'rationale'].includes(key));
  if (record.kind !== PROPOSAL_KIND || record.version !== 1 || unknown.length > 0 || record.recipe === undefined) {
    throw new ProposalError('proposal.envelope', `A proposal envelope has kind "${PROPOSAL_KIND}", version 1, a recipe and an optional rationale.`);
  }
  return { recipe: record.recipe, rationale: plainText(record.rationale, MAX_RATIONALE_CHARS) };
}

const same = (left: unknown, right: unknown): boolean => canonicalJson(left) === canonicalJson(right);
const show = (value: unknown): string => typeof value === 'object' ? 'a different value' : String(value);

function diffRecipes(current: IconRecipeV1 | null, proposed: IconRecipeV1): RecipeChange[] {
  const changes: RecipeChange[] = [];
  if (!current) {
    changes.push({ scope: 'node', op: 'added', id: '*', summary: `New recipe with ${proposed.nodes.length} ${proposed.nodes.length === 1 ? 'node' : 'nodes'}` });
    return changes;
  }
  if (!same(current.canvas, proposed.canvas)) {
    changes.push({ scope: 'canvas', op: 'changed', id: 'canvas', summary: `Canvas ${current.canvas.width}×${current.canvas.height} → ${proposed.canvas.width}×${proposed.canvas.height}` });
  }
  if (current.style !== proposed.style) changes.push({ scope: 'style', op: 'changed', id: 'style', summary: `Style ${current.style} → ${proposed.style}` });
  const before = current.parameters ?? {};
  const after = proposed.parameters ?? {};
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const was = Object.hasOwn(before, name) ? before[name] : undefined;
    const now = Object.hasOwn(after, name) ? after[name] : undefined;
    if (was === undefined) changes.push({ scope: 'parameter', op: 'added', id: name, summary: `Parameter ${name} added` });
    else if (now === undefined) changes.push({ scope: 'parameter', op: 'removed', id: name, summary: `Parameter ${name} removed` });
    else if (!same(was, now)) {
      const value = (parameter: typeof was): unknown => typeof parameter === 'object' ? parameter.default : parameter;
      changes.push({ scope: 'parameter', op: 'changed', id: name, summary: same(value(was), value(now)) ? `Parameter ${name} limits changed`
        : `Parameter ${name} ${show(value(was))} → ${show(value(now))}` });
    }
  }
  if (!same(current.paint, proposed.paint)) changes.push({ scope: 'paint', op: 'changed', id: 'paint', summary: 'Shared paint changed' });
  const before$ = new Map(current.nodes.map(node => [node.id, node]));
  const after$ = new Map(proposed.nodes.map(node => [node.id, node]));
  for (const [id, node] of after$) {
    const was = before$.get(id);
    if (!was) changes.push({ scope: 'node', op: 'added', id, summary: `Node ${id} (${node.type}) added` });
    else if (!same(was, node)) changes.push({ scope: 'node', op: 'changed', id, summary: `Node ${id} (${node.type}) changed` });
  }
  for (const [id, node] of before$) if (!after$.has(id)) changes.push({ scope: 'node', op: 'removed', id, summary: `Node ${id} (${node.type}) removed` });
  return changes;
}

/**
 * Validate a raw reply and describe what applying it would do. Throws `ProposalError` (parsing, size, envelope, canvas,
 * components) or `RecipeError` (schema and semantics) with stable codes; callers show derived text, never parse messages.
 */
export function reviewProposal(raw: unknown, context: ReviewContext): ProposalReview {
  const parsed = parseProposal(raw);
  const recipe = assertRecipe(parsed.recipe);
  const evaluation = evaluateRecipe(recipe, { idNamespace: context.idNamespace });
  if (context.current && !same(context.current.canvas, recipe.canvas)) {
    throw new ProposalError('proposal.canvas-change', 'A proposal that modifies an icon must keep its canvas; create a new icon for a different size.');
  }
  if (context.componentIds) {
    for (const node of recipe.nodes) {
      if (node.type === 'component' && !context.componentIds.includes(node.componentId)) {
        throw new ProposalError('proposal.component-unknown', `Node ${node.id} uses a component this project does not have.`);
      }
    }
  }
  const previous = context.current ? evaluateRecipe(context.current, { idNamespace: context.idNamespace }) : null;
  const was = new Map((previous?.nodes ?? []).map((node, index) => [node.id, { node, recipeNodeId: previous!.sourceMap[index]!.recipeNodeId }]));
  const geometry: GeometryChange[] = [];
  evaluation.nodes.forEach((node, index) => {
    const recipeNodeId = evaluation.sourceMap[index]!.recipeNodeId;
    const old = was.get(node.id);
    if (!old) geometry.push({ recipeNodeId, nodeId: node.id, status: 'added' });
    else if (!same(old.node, node)) geometry.push({ recipeNodeId, nodeId: node.id, status: 'changed' });
  });
  const now = new Set(evaluation.nodes.map(node => node.id));
  for (const [nodeId, { recipeNodeId }] of was) if (!now.has(nodeId)) geometry.push({ recipeNodeId, nodeId, status: 'removed' });
  return { recipe, rationale: parsed.rationale, evaluation, changes: diffRecipes(context.current, recipe), geometry };
}

export function proposalRequest(instruction: string, recipe: IconRecipeV1 | null): ProposalRequest {
  return { contract: PROPOSAL_KIND, instruction: plainText(instruction, MAX_INSTRUCTION_CHARS), recipe: recipe === null ? null : structuredClone(recipe) };
}

export { RecipeError };
