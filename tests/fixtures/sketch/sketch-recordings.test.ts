import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { prepareSvgImportSync } from '../../../packages/import-svg/src/node.js';
import { assertProject } from '../../../packages/project-model/src/index.js';
import { fitStroke, type SketchNode } from '../../../packages/sketch/src/index.js';
import { prng, RECORDINGS, type Recording } from '../../../packages/sketch/src/test-recordings.js';
import { longStroke } from './long-stroke.js';
import { iconSvg, maxDeviationFrom, projectWith, runRecording, uid } from './render.js';

// ADR-037 (Phase 10, D1): the sketch stroke engine on synthetic hand-drawn recordings: recognition, deviation, node counts,
// snapping, determinism, golden SVG, the node.add route with the project validators, the strict importer, and timing.
const goldenDir = resolve('tests/fixtures/sketch/golden');
const update = process.env.UPDATE_GOLDENS === '1';
const byName = (name: string): Recording => RECORDINGS.find(r => r.name === name)!;

/** Largest number of on-curve nodes the freehand fit may use per recording. */
const NODE_BOUND: Record<string, number> = {
  'jittery-line': 4, 'diagonal-line': 3, circle: 5, ellipse: 8, 'rough-square': 7, 'rounded-rect': 12, triangle: 5, arc: 4, 'check-mark': 4,
  's-curve': 6, 'nearly-closed-loop': 10, house: 7, heart: 7, magnifier: 5,
};

describe('sketch recordings (ADR-037)', () => {
  const runs = RECORDINGS.map(recording => ({ recording, results: runRecording(recording) }));

  it.each(runs)('$recording.name: recognition, deviation and node count', ({ recording, results }) => {
    expect(results.map(r => r.recognized?.kind ?? null)).toEqual(recording.expect);
    results.forEach((result, i) => {
      const samples = recording.strokes[i]!;
      expect(result.stats.maxDeviation, `${recording.name} freehand deviation`).toBeLessThan(0.45);
      expect(maxDeviationFrom(samples, result.freehand), `${recording.name} freehand vs raw`).toBeLessThan(0.45);
      expect(maxDeviationFrom(samples, result.node), `${recording.name} result vs raw`).toBeLessThan(0.65);
      expect(result.stats.nodes, `${recording.name} nodes`).toBeLessThanOrEqual(NODE_BOUND[recording.name]!);
      if (result.recognized) expect(result.recognized.confidence).toBeGreaterThanOrEqual(0.6);
    });
  });

  it('snaps lines to angles and the grid, shapes to the grid, and polygons to axis-aligned sides', () => {
    const node = (name: string, i = 0): SketchNode => runs.find(r => r.recording.name === name)!.results[i]!.node;
    const onGrid = (...values: number[]): void => { for (const v of values) expect(Number.isInteger(v * 2), `${v}`).toBe(true); };
    const line = node('jittery-line');
    if (line.type !== 'line') throw new Error('line expected');
    expect(line.y1).toBe(line.y2);
    onGrid(line.x1, line.y1, line.x2);
    const diagonal = node('diagonal-line');
    if (diagonal.type !== 'line') throw new Error('line expected');
    expect(Math.abs(diagonal.x2 - diagonal.x1)).toBe(Math.abs(diagonal.y2 - diagonal.y1));
    onGrid(diagonal.x1, diagonal.y1, diagonal.x2, diagonal.y2);
    expect(node('circle')).toMatchObject({ type: 'ellipse', cx: 12, cy: 12, rx: 7.5, ry: 7.5 });
    expect(node('rough-square')).toMatchObject({ type: 'rect', x: 5, y: 5, width: 14, height: 14, rx: 0 });
    // The rounded rectangle's radius snaps to the set roundness (2), not the drawn 2.2.
    expect(node('rounded-rect')).toMatchObject({ type: 'rect', x: 4, y: 6, width: 16, height: 12, rx: 2, ry: 2 });
    expect(node('house')).toMatchObject({ type: 'polyline', closed: true, points: [6, 20, 6, 11, 12, 5, 18, 11, 18, 20] });
    expect(node('check-mark')).toMatchObject({ type: 'polyline', closed: false, points: [5, 12.5, 10, 17.5, 19.5, 6.5] });
    const handle = node('magnifier', 1);
    if (handle.type !== 'line') throw new Error('line expected');
    expect(handle.x2 - handle.x1).toBe(handle.y2 - handle.y1);
    onGrid(handle.x1, handle.y1, handle.x2, handle.y2);
    const arc = node('arc');
    expect(arc.type === 'path' && arc.path[0]!.segments.every(s => s.k === 'C')).toBe(true);
  });

  it('joins a second stroke to the free end of the first', () => {
    const first = fitStroke(byName('check-mark').strokes[0]!)!;
    const tail = Array.from({ length: 40 }, (_, i) => ({ x: 19.8 + i * 0.05, y: 6.8 + i * 0.25, t: i * 8 }));
    const second = fitStroke(tail, { snap: { endpoints: { points: [{ x: 19.5, y: 6.5 }] } } })!;
    expect(first.node.type).toBe('polyline');
    expect(second.snaps.find(s => s.at === 'start')).toMatchObject({ target: 'endpoint', endpoint: 0 });
    expect(second.node.type === 'line' && [second.node.x1, second.node.y1]).toEqual([19.5, 6.5]);
  });

  it('is deterministic: repeated runs and a shuffled run order give byte-identical output', () => {
    const reference = new Map(runs.map(({ recording, results }) => [recording.name, JSON.stringify(results)]));
    const random = prng(31);
    const order = [...RECORDINGS];
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [order[i], order[j]] = [order[j]!, order[i]!]; }
    for (const recording of [...order, ...order]) expect(JSON.stringify(runRecording(recording)), recording.name).toBe(reference.get(recording.name));
  });

  it.each(runs)('$recording.name matches its golden SVG (UPDATE_GOLDENS=1 regenerates) and imports strictly with no diagnostics', ({ recording, results }) => {
    const { project, icons } = projectWith([{ name: recording.name, nodes: results.map(r => r.node) }]);
    const svg = `${iconSvg(project, icons[0]!)}\n`;
    const path = resolve(goldenDir, `${recording.name}.svg`);
    if (update) { mkdirSync(goldenDir, { recursive: true }); writeFileSync(path, svg); }
    expect(existsSync(path), `${path} missing`).toBe(true);
    expect(svg).toBe(readFileSync(path, 'utf8'));
    // The importer rejects the compiler's accessibility attribute as content; strip exactly that, as the export re-parse does.
    let n = 0x500;
    const imported = prepareSvgImportSync(new TextEncoder().encode(svg.replace(' aria-hidden="true"', '')), { iconId: uid(0x400), provenanceId: uid(0x401), name: recording.name,
      nextNodeId: () => uid(n++), strict: true });
    expect(imported.diagnostics).toEqual([]);
    expect(imported.conversions ?? []).toEqual([]);
    expect(imported.icon.nodes).toHaveLength(results.length);
  });

  it('every result and every freehand fit enters through node.add and passes the project validators, in outline and filled sets', () => {
    for (const style of ['outline', 'filled'] as const) {
      const options = { style: { visualLanguage: style } };
      const icons = RECORDINGS.map(recording => {
        const results = runRecording(recording, options);
        return { name: recording.name, nodes: [...results.map(r => r.node), ...results.map(r => r.freehand)] };
      });
      const { project, dispatcher } = projectWith(icons, { style });
      expect(() => assertProject(project)).not.toThrow();
      expect(project.icons.flatMap(icon => icon.nodes)).toHaveLength(2 * RECORDINGS.reduce((n, r) => n + r.strokes.length, 0));
      // Undo removes the last inserted stroke: each stroke is one undo step.
      const before = project.icons.at(-1)!.nodes.length;
      dispatcher.dispatch({ commandVersion: '1.0', projectId: uid(1), issuedAt: '2026-12-14T00:00:00Z', actor: { kind: 'user' }, commandId: uid(0x9000), type: 'history.undo', payload: {} });
      expect(dispatcher.project!.icons.at(-1)!.nodes).toHaveLength(before - 1);
      if (style === 'filled') {
        const closed = icons.flatMap(i => i.nodes).filter(n => (n.type === 'path' && n.path[0]!.closed) || n.type === 'rect' || n.type === 'ellipse' || (n.type === 'polyline' && n.closed));
        expect(closed.length).toBeGreaterThan(5);
        for (const node of closed) expect('stroke' in node && node.stroke, node.type).toBeFalsy();
      }
    }
  });

  it('fits a 2000-sample stroke quickly (report only; the hard gate is generous)', () => {
    const samples = longStroke(2000);
    for (let i = 0; i < 5; i++) fitStroke(samples);
    const runsCount = 20;
    const t0 = performance.now();
    for (let i = 0; i < runsCount; i++) fitStroke(samples);
    const mean = (performance.now() - t0) / runsCount;
    process.stdout.write(`sketch: 2000-sample stroke fitted in ${mean.toFixed(2)} ms on average\n`);
    expect(mean).toBeLessThan(100);
  });
});
