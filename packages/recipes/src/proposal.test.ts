import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAX_PROPOSAL_BYTES, MAX_RATIONALE_CHARS, PROPOSAL_KIND, ProposalError, RecipeError, proposalRequest, reviewProposal, type IconRecipeV1 } from './index.js';

const medical = JSON.parse(readFileSync('tests/fixtures/recipes/medical-document.json', 'utf8')) as IconRecipeV1;
const NS = '0198e09b-a810-7000-8000-000000000001';
const review = (raw: unknown, current: IconRecipeV1 | null = medical) => reviewProposal(raw, { current, idNamespace: NS });
const code = (run: () => unknown): string | undefined => {
  try { run(); } catch (error) { return error instanceof ProposalError || error instanceof RecipeError ? error.code : `other:${String(error)}`; }
  return undefined;
};
const envelope = (recipe: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ kind: PROPOSAL_KIND, version: 1, recipe, ...extra });

describe('AI proposal gateway: validation before preview', () => {
  it('rejects text that is not a JSON object, with stable codes', () => {
    expect(code(() => review(42))).toBe('proposal.not-text');
    expect(code(() => review('Sure! Here is your icon: <svg onload=alert(1)>'))).toBe('proposal.not-json');
    expect(code(() => review('version: 1\ncanvas: { width: 24, height: 24 }'))).toBe('proposal.not-json');
    expect(code(() => review('[1,2]'))).toBe('proposal.not-object');
    expect(code(() => review('null'))).toBe('proposal.not-object');
  });

  it('rejects oversized proposals before parsing them', () => {
    expect(code(() => review(' '.repeat(MAX_PROPOSAL_BYTES + 1)))).toBe('proposal.too-large');
    // Multi-byte text counts in bytes, not characters.
    expect(code(() => review('€'.repeat(Math.ceil(MAX_PROPOSAL_BYTES / 3) + 1)))).toBe('proposal.too-large');
  });

  it('rejects schema-invalid and code-shaped recipes, and recipes the evaluator refuses', () => {
    const bad = (patch: Record<string, unknown>) => ({ ...structuredClone(medical), ...patch });
    expect(code(() => review(JSON.stringify(bad({ version: 2 }))))).toBe('recipe.schema');
    expect(code(() => review(JSON.stringify(bad({ nodes: [{ type: 'script', id: 'x', src: 'https://evil.example/x.js' }] }))))).toBe('recipe.schema');
    expect(code(() => review(JSON.stringify(bad({ nodes: [{ type: 'rect', id: 'a', x: 'process.exit()', y: 1, width: 3, height: 3 }] }))))).toBe('recipe.schema');
    expect(code(() => review(JSON.stringify(bad({ nodes: [] }))))).toBe('recipe.schema');
    expect(code(() => review(JSON.stringify(bad({ nodes: Array.from({ length: 257 }, (_, index) => ({ type: 'rect', id: `n${index}`, x: 1, y: 1, width: 2, height: 2 })) }))))).toBe('recipe.schema');
    expect(code(() => review(JSON.stringify(bad({ nodes: [{ type: 'rect', id: 'a', x: '$missing', y: 1, width: 3, height: 3 }] }))))).toBe('recipe.parameter-unknown');
  });

  it('rejects unknown envelope keys, wrong kinds and a missing recipe', () => {
    expect(code(() => review(envelope(medical, { exec: 'rm -rf /' })))).toBe('proposal.envelope');
    expect(code(() => review(JSON.stringify({ kind: 'other', version: 1, recipe: medical })))).toBe('proposal.envelope');
    expect(code(() => review(JSON.stringify({ kind: PROPOSAL_KIND, version: 1 })))).toBe('proposal.envelope');
    expect(code(() => review(JSON.stringify({ kind: PROPOSAL_KIND, version: 2, recipe: medical })))).toBe('proposal.envelope');
  });

  it('refuses to change the canvas of an existing icon and unknown components', () => {
    expect(code(() => review(envelope({ ...medical, canvas: { width: 32, height: 32 } })))).toBe('proposal.canvas-change');
    expect(review(envelope({ ...medical, canvas: { width: 32, height: 32 } }), null).evaluation.viewBox).toEqual([0, 0, 32, 32]);
    const withComponent = { ...medical, nodes: [...medical.nodes, { type: 'component', id: 'logo', componentId: '0198e09b-a810-7000-8000-0000000000aa' }] };
    expect(code(() => reviewProposal(envelope(withComponent), { current: null, idNamespace: NS, componentIds: [] }))).toBe('proposal.component-unknown');
    expect(reviewProposal(envelope(withComponent), { current: null, idNamespace: NS, componentIds: ['0198e09b-a810-7000-8000-0000000000aa'] }).geometry).toHaveLength(3);
  });
});

describe('AI proposal gateway: the preview is data', () => {
  it('accepts a bare recipe or a fenced envelope and describes parameter edits as the only changes', () => {
    const edited = { ...medical, parameters: { ...medical.parameters, radius: 4 } };
    const result = review('```json\n' + envelope(edited, { rationale: 'Rounder corners' }) + '\n```');
    expect(result.rationale).toBe('Rounder corners');
    expect(result.changes).toEqual([{ scope: 'parameter', op: 'changed', id: 'radius', summary: 'Parameter radius 2 → 4' }]);
    // Only the node that depends on `radius` moves; ids are stable, so the rest of the icon is untouched.
    expect(result.geometry).toEqual([{ recipeNodeId: 'body', nodeId: result.evaluation.nodes[0]!.id, status: 'changed' }]);
    expect(review(JSON.stringify(edited)).changes).toEqual(result.changes);
  });

  it('reports added and removed nodes, and a new recipe has no baseline', () => {
    const changed = { ...medical, nodes: [medical.nodes[0]!, { type: 'circle', id: 'dot', cx: 12, cy: 6, r: 1 }] };
    const result = review(envelope(changed));
    expect(result.changes.map(change => `${change.op}:${change.id}`)).toEqual(['added:dot', 'removed:cross']);
    expect(result.geometry.map(change => `${change.status}:${change.recipeNodeId}`)).toEqual(['added:dot', 'removed:cross']);
    expect(review(envelope(medical), null).changes[0]!.summary).toBe('New recipe with 2 nodes');
  });

  it('keeps the rationale as bounded plain text', () => {
    const hostile = `<img src=x onerror=alert(1)>‮\u0000${'long '.repeat(400)}`;
    const text = review(envelope(medical, { rationale: hostile })).rationale;
    expect(text.length).toBeLessThanOrEqual(MAX_RATIONALE_CHARS);
    expect(text).not.toMatch(/[\u0000‮]/);
    expect(review(envelope(medical, { rationale: 7 })).rationale).toBe('');
  });

  it('does not mutate its inputs and builds a request that carries only the instruction and the recipe', () => {
    const before = JSON.stringify(medical);
    review(envelope(medical));
    expect(JSON.stringify(medical)).toBe(before);
    const request = proposalRequest('Make the corners rounder\u0007', medical);
    expect(request).toEqual({ contract: PROPOSAL_KIND, instruction: 'Make the corners rounder', recipe: medical });
    expect(request.recipe).not.toBe(medical);
  });
});
