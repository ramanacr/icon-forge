import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertProject, canonicalJson, quantize, type ProjectV1, type SceneNodeV1 } from '@iconforge/project-model';
import { RecipeError, assertRecipe, evaluateRecipe, recipeNodeUuid, type RecipeEvaluation } from './index.js';

const dir = 'tests/fixtures/recipes';
const golden = JSON.parse(readFileSync(`${dir}/golden.json`, 'utf8')) as Record<string, string>;
const fixtures = Object.fromEntries(readdirSync(dir).filter(file => file.endsWith('.json') && file !== 'golden.json')
  .map(file => [file.replace(/\.json$/, ''), JSON.parse(readFileSync(`${dir}/${file}`, 'utf8')) as Record<string, any>]));
const NS = '0198e09b-a810-7000-8000-000000000001';
const sha = (value: unknown): string => createHash('sha256').update(canonicalJson(value)).digest('hex');

function asProject(evaluation: RecipeEvaluation): ProjectV1 {
  return { schemaVersion: '1.0', id: NS, name: 'Recipe fixture', revision: 1,
    designSystem: { grid: { width: 24, height: 24 }, safeArea: { top: 2, right: 2, bottom: 2, left: 2 }, style: 'outline',
      stroke: { width: 2, cap: 'round', join: 'round', miterLimit: 4 }, cornerRadius: 2, defaultPaintToken: 'currentColor',
      naming: { pattern: 'kebab', reserved: [] }, severities: {} },
    tokens: [{ name: 'ink', light: '#111111' }, { name: 'accent.soft', light: '#ffd6d6' }], provenance: [], exportProfiles: [],
    components: [{ id: '0198e09b-a810-7000-8000-0000000000aa', name: 'logo', nodes: [], parameters: [
      { name: 'strokeWidth', type: 'number', default: 2 }, { name: 'showDot', type: 'boolean', default: true },
      { name: 'label', type: 'string', default: '' }] }],
    icons: [{ id: '0198e09b-a810-7000-8000-000000000002', name: 'recipe', aliases: [], tags: [], viewBox: evaluation.viewBox,
      nodes: evaluation.nodes, variants: [], accessibility: { kind: 'decorative' }, provenanceIds: [] }] };
}

function numbers(value: unknown, path = '', out: [string, number][] = []): [string, number][] {
  if (typeof value === 'number') out.push([path, value]);
  else if (Array.isArray(value)) value.forEach((item, index) => numbers(item, `${path}/${index}`, out));
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) numbers(item, `${path}/${key}`, out);
  return out;
}

const code = (fn: () => unknown): string => {
  try { fn(); } catch (error) { if (error instanceof RecipeError) return error.code; throw error; }
  throw new Error('expected a RecipeError');
};

describe('recipe fixtures', () => {
  it.each(Object.keys(fixtures))('%s evaluates to valid, quantized canonical scene nodes matching the golden hash', name => {
    const input = structuredClone(fixtures[name]);
    const evaluation = evaluateRecipe(input, { idNamespace: NS });
    expect(input).toEqual(fixtures[name]);
    expect(() => assertProject(asProject(evaluation))).not.toThrow();
    for (const [path, value] of numbers(evaluation.nodes)) {
      expect(quantize(value, /\/transform\/[0-3]$/.test(path) ? 6 : 3), path).toBe(value);
    }
    expect(evaluation.sourceMap.map(entry => entry.nodeId)).toEqual(evaluation.nodes.map(node => node.id));
    expect(sha(evaluation)).toBe(golden[name]);
    expect(sha(evaluateRecipe(fixtures[name], { idNamespace: NS }))).toBe(golden[name]);
  });

  it('changing a parameter changes only the nodes that depend on it, keeping ids stable', () => {
    for (const recipe of Object.values(fixtures)) {
      const before = evaluateRecipe(recipe, { idNamespace: NS });
      for (const [name, declared] of Object.entries((recipe.parameters ?? {}) as Record<string, any>)) {
        const value = typeof declared === 'object' ? declared.default : declared;
        const next = typeof value === 'boolean' ? !value : value + (declared.max !== undefined && value + 1 > declared.max ? -1 : 1);
        const after = evaluateRecipe(recipe, { idNamespace: NS, arguments: { [name]: next } });
        expect(after.nodes.map(node => node.id)).toEqual(before.nodes.map(node => node.id));
        let changed = 0;
        before.nodes.forEach((node, index) => {
          const depends = before.sourceMap[index]!.parameters.includes(name);
          if (!depends) expect(after.nodes[index], `${name} must not touch ${node.name}`).toEqual(node);
          else if (canonicalJson(after.nodes[index]) !== canonicalJson(node)) changed++;
        });
        expect(changed, `${name} changes some geometry`).toBeGreaterThan(0);
      }
    }
  });

  it('records parameter dependencies through anchors', () => {
    const map = evaluateRecipe(fixtures.anchors!).sourceMap;
    expect(map.find(entry => entry.recipeNodeId === 'rule')!.parameters).toEqual(['inset']);
    expect(map.find(entry => entry.recipeNodeId === 'badge')!.parameters).toEqual(['badge', 'dot', 'inset']);
    expect(map.find(entry => entry.recipeNodeId === 'check')!.parameters).toEqual(['weight']);
  });

  it('derives deterministic, namespaced UUID-shaped node ids', () => {
    const a = evaluateRecipe(fixtures['medical-document']!, { idNamespace: 'a' }).nodes.map(node => node.id);
    const b = evaluateRecipe(fixtures['medical-document']!, { idNamespace: 'b' }).nodes.map(node => node.id);
    expect(a[0]).toBe(recipeNodeUuid('a', 'body'));
    expect(a[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a).not.toEqual(b);
  });

  it('hides nodes through boolean parameters without changing ids', () => {
    const shown = evaluateRecipe(fixtures.anchors!);
    const hidden = evaluateRecipe(fixtures.anchors!, { arguments: { badge: false } });
    const badge = (evaluation: RecipeEvaluation): SceneNodeV1 => evaluation.nodes.find(node => node.name === 'badge')!;
    expect(badge(shown).visible).toBe(true);
    expect(badge(hidden)).toEqual({ ...badge(shown), visible: false });
  });
});

describe('declarative, non-executable schema (ADR-007)', () => {
  const base = (node: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    ({ version: 1, canvas: { width: 24, height: 24 }, style: 'outline', parameters: { w: 2, on: true }, nodes: [node], ...extra });
  const rect = { type: 'rect', id: 'a', x: 1, y: 1, width: 4, height: 4 };

  it('rejects code-shaped strings, unknown operators and unknown keys', () => {
    for (const bad of [{ ...rect, x: 'alert(1)' }, { ...rect, x: '$w + 1' }, { ...rect, x: '${w}' }, { ...rect, x: { op: 'pow', args: [2, 2] } },
      { ...rect, x: { op: 'add', args: [1, 2, 3] } }, { ...rect, onload: 'x()' }, { ...rect, type: 'script' }, { ...rect, x: 1e9 },
      { ...rect, paint: { stroke: 'url(javascript:alert(1))' } }, { ...rect, id: '__proto__' }]) {
      expect(code(() => evaluateRecipe(base(bad))), JSON.stringify(bad)).toBe('recipe.schema');
    }
    expect(code(() => assertRecipe({ ...base(rect), version: 2 }))).toBe('recipe.schema');
    expect(code(() => assertRecipe({ ...base(rect), expression: 'process.exit()' }))).toBe('recipe.schema');
  });

  it('never evaluates code in its own source', () => {
    const source = readFileSync('packages/recipes/src/evaluate.ts', 'utf8');
    expect(source).not.toMatch(/\beval\s*\(|new\s+Function|\bFunction\s*\(|import\s*\(/);
  });

  it('reports semantic errors with stable codes', () => {
    expect(code(() => evaluateRecipe(base({ ...rect, x: '$nope' })))).toBe('recipe.parameter-unknown');
    expect(code(() => evaluateRecipe(base({ ...rect, x: '$on' })))).toBe('recipe.parameter-type');
    expect(code(() => evaluateRecipe(base({ ...rect, visible: '$w' })))).toBe('recipe.parameter-type');
    expect(code(() => evaluateRecipe(base({ ...rect, x: { anchor: 'a', at: 'left' } })))).toBe('recipe.anchor-unknown');
    expect(code(() => evaluateRecipe({ ...base(rect), nodes: [{ ...rect, x: { anchor: 'b', at: 'left' } }, { ...rect, id: 'b' }] }))).toBe('recipe.anchor-unknown');
    expect(code(() => evaluateRecipe({ ...base(rect), nodes: [{ type: 'component', id: 'c', componentId: NS }, { ...rect, x: { anchor: 'c', at: 'left' } }] })))
      .toBe('recipe.anchor-unbounded');
    expect(code(() => evaluateRecipe({ ...base(rect), nodes: [rect, rect] }))).toBe('recipe.node-duplicate');
    let deep: unknown = 1;
    for (let index = 0; index < 10; index++) deep = { op: 'add', args: [deep, 0] };
    expect(code(() => evaluateRecipe(base({ ...rect, x: deep })))).toBe('recipe.expression-depth');
    expect(code(() => evaluateRecipe(base({ ...rect, x: { op: 'div', args: [1, 0] } })))).toBe('recipe.division-by-zero');
    expect(code(() => evaluateRecipe(base({ ...rect, width: -1 })))).toBe('recipe.negative-size');
    expect(code(() => evaluateRecipe(base({ ...rect, x: { op: 'mul', args: [4096, 2] } })))).toBe('recipe.out-of-range');
    expect(code(() => evaluateRecipe(base({ type: 'regularPolygon', id: 'p', cx: 1, cy: 1, r: 1, sides: 2.5 })))).toBe('recipe.sides-invalid');
    expect(code(() => evaluateRecipe(base({ type: 'polyline', id: 'p', points: [1, 2, 3, 4, 5], closed: false })))).toBe('recipe.points-odd');
    expect(code(() => evaluateRecipe(base({ type: 'arc', id: 'p', cx: 1, cy: 1, r: 1, start: 10, end: 10 })))).toBe('recipe.arc-sweep');
    expect(code(() => evaluateRecipe(base(rect), { arguments: { nope: 1 } }))).toBe('recipe.argument-unknown');
    expect(code(() => evaluateRecipe(base(rect), { arguments: { w: true } }))).toBe('recipe.argument-type');
    expect(code(() => evaluateRecipe(fixtures.trig!, { arguments: { sides: 13 } }))).toBe('recipe.argument-range');
  });
});
