import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';

let outputDir: string;
let server: Server;
let baseUrl: string;

test.beforeAll(async () => {
  outputDir = await mkdtemp(join(tmpdir(), 'iconforge-s02-'));
  await writeFile(join(outputDir, 'package.json'), '{"type":"module"}');
  await build({ entryPoints: [resolve('packages/geometry-paper/src/worker-spike.ts')], outfile: join(outputDir, 'worker.js'),
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022' });
  const minified = await build({ entryPoints: [resolve('packages/geometry-paper/src/worker-spike.ts')],
    bundle: true, write: false, minify: true, format: 'esm', platform: 'browser', target: 'es2022' });
  expect(gzipSync(minified.outputFiles[0]!.contents, { level: 9 }).length).toBeLessThanOrEqual(120 * 1024);
  server = createServer(async (request, response) => {
    if (request.url !== '/worker.js') { response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>'); return; }
    response.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(join(outputDir, 'worker.js')));
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server) await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
  await rm(outputDir, { recursive: true, force: true });
});

test('S-02 Paper.js runs a Boolean in a DOM-free worker', async ({ page }) => {
  await page.goto(baseUrl);
  const result = await page.evaluate(async () => new Promise<unknown>((resolve, reject) => {
    const worker = new Worker('/worker.js', { type: 'module' });
    worker.onmessage = event => { worker.terminate(); resolve(event.data); };
    worker.onerror = event => { worker.terminate(); reject(new Error(event.message)); };
    worker.postMessage({});
  }));
  expect(result).toMatchObject({ domAvailable: false, canvasAvailable: false, inputsUnchanged: true, canonicalInputsUnchanged: true,
    areas: { union: 150, subtract: 50, intersect: 50, exclude: 100 },
    edgeAreas: { coincidentUnion: 100, coincidentIntersect: 100, touchingUnion: 200, touchingIntersect: 0 },
    canonicalResult: { diagnostics: [], path: expect.any(Array) },
    invalidResult: { path: null, diagnostics: [{ code: 'boolean.invalid-input', severity: 'error' }] } });
  const canonical = (result as { canonicalResult: { path: Array<{ start: [number, number]; segments: Array<{ to: [number, number] }>; closed: boolean }> } }).canonicalResult;
  expect(canonical.path.length).toBeGreaterThan(0);
  const area = canonical.path.reduce((total, subpath) => {
    expect(subpath.closed).toBe(true);
    const points = [subpath.start, ...subpath.segments.map(segment => segment.to)];
    for (const point of points) for (const coordinate of point) expect(coordinate * 1000).toBeCloseTo(Math.round(coordinate * 1000), 6);
    return total + Math.abs(points.reduce((sum, point, index) => {
      const next = points[(index + 1) % points.length]!;
      return sum + point[0] * next[1] - next[0] * point[1];
    }, 0) / 2);
  }, 0);
  expect(area).toBeCloseTo(150, 3);
  const iouByOperation = await page.evaluate((operations: Record<string, { path: Array<{
    start: [number, number]; segments: Array<{ k: 'L' | 'Q' | 'C'; to: [number, number]; c?: [number, number];
      c1?: [number, number]; c2?: [number, number] }>; closed: boolean }>; diagnostics: unknown[] }>) => {
    const operationModes: Record<string, GlobalCompositeOperation> = {
      union: 'source-over', subtract: 'destination-out', intersect: 'source-in', exclude: 'xor',
    };
    const occupancy = (canvas: HTMLCanvasElement): Uint8Array => {
      const rgba = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
      return Uint8Array.from({ length: canvas.width * canvas.height }, (_, index) => rgba[index * 4 + 3]! > 127 ? 1 : 0);
    };
    const makeCanvas = (): HTMLCanvasElement => { const canvas = document.createElement('canvas'); canvas.width = 220; canvas.height = 120; return canvas; };
    return Object.fromEntries(Object.entries(operations).map(([name, output]) => {
      const reference = makeCanvas();
      const referenceContext = reference.getContext('2d')!;
      referenceContext.scale(10, 10);
      referenceContext.fillRect(0, 0, 10, 10);
      referenceContext.globalCompositeOperation = operationModes[name]!;
      referenceContext.fillRect(5, 0, 10, 10);
      const actual = makeCanvas();
      const actualContext = actual.getContext('2d')!;
      actualContext.scale(10, 10);
      const path = new Path2D();
      for (const subpath of output.path) {
        path.moveTo(...subpath.start);
        for (const segment of subpath.segments) {
          if (segment.k === 'L') path.lineTo(...segment.to);
          else if (segment.k === 'Q') path.quadraticCurveTo(...segment.c!, ...segment.to);
          else path.bezierCurveTo(...segment.c1!, ...segment.c2!, ...segment.to);
        }
        if (subpath.closed) path.closePath();
      }
      actualContext.fill(path);
      const expected = occupancy(reference);
      const observed = occupancy(actual);
      let intersection = 0;
      let union = 0;
      for (let index = 0; index < expected.length; index++) {
        if (expected[index] && observed[index]) intersection++;
        if (expected[index] || observed[index]) union++;
      }
      return [name, union === 0 ? 1 : intersection / union];
    }));
  }, (result as { canonicalOperations: Record<string, { path: Array<{ start: [number, number]; segments: Array<{
    k: 'L' | 'Q' | 'C'; to: [number, number]; c?: [number, number]; c1?: [number, number]; c2?: [number, number] }>; closed: boolean }>; diagnostics: unknown[] }> }).canonicalOperations);
  for (const [operation, iou] of Object.entries(iouByOperation)) expect(iou, operation).toBeGreaterThanOrEqual(0.999);
});

test('S-02 reports an intersection that collapses below coordinate quantum', async ({ page }) => {
  await page.goto(baseUrl);
  const result = await page.evaluate(async () => new Promise<any>((resolve, reject) => {
    const worker = new Worker('/worker.js', { type: 'module' });
    worker.onmessage = event => { worker.terminate(); resolve(event.data); };
    worker.onerror = event => { worker.terminate(); reject(new Error(event.message)); };
    worker.postMessage({ case: 'near-degenerate' });
  }));
  expect(result.representable.diagnostics).toEqual([]);
  expect(result.representable.path).toHaveLength(1);
  expect(result.collapsed).toEqual({ path: null,
    diagnostics: [{ code: 'boolean.unsupported-geometry', severity: 'error' }] });
});

test('S-02 clip-like intersection preserves a nested hole and matches Canvas', async ({ page }) => {
  await page.goto(baseUrl);
  const result = await page.evaluate(async () => {
    type Point = [number, number];
    type Subpath = { start: Point; segments: Array<{ k: 'L' | 'Q' | 'C'; to: Point;
      c?: Point; c1?: Point; c2?: Point }>; closed: boolean };
    const fixture = await new Promise<{ left: Subpath[]; right: Subpath[];
      result: { path: Subpath[] | null; diagnostics: unknown[] }; inputsUnchanged: boolean }>((resolve, reject) => {
      const worker = new Worker('/worker.js', { type: 'module' });
      worker.onmessage = event => { worker.terminate(); resolve(event.data); };
      worker.onerror = event => { worker.terminate(); reject(new Error(event.message)); };
      worker.postMessage({ case: 'clip-like' });
    });
    if (!fixture.inputsUnchanged || !fixture.result.path || fixture.result.diagnostics.length) {
      throw new Error('Clip-like Boolean failed or mutated its inputs');
    }
    const pathFor = (parts: Subpath[]): Path2D => {
      const path = new Path2D();
      for (const part of parts) {
        path.moveTo(...part.start);
        for (const segment of part.segments) {
          if (segment.k === 'L') path.lineTo(...segment.to);
          else if (segment.k === 'Q') path.quadraticCurveTo(...segment.c!, ...segment.to);
          else path.bezierCurveTo(...segment.c1!, ...segment.c2!, ...segment.to);
        }
        if (part.closed) path.closePath();
      }
      return path;
    };
    const render = (first: Path2D, second?: Path2D): Uint8Array => {
      const canvas = document.createElement('canvas');
      canvas.width = 480; canvas.height = 480;
      const context = canvas.getContext('2d')!;
      context.scale(20, 20);
      context.fill(first);
      if (second) { context.globalCompositeOperation = 'source-in'; context.fill(second); }
      const pixels = context.getImageData(0, 0, 480, 480).data;
      return Uint8Array.from({ length: 480 * 480 }, (_, index) => pixels[index * 4 + 3]! > 127 ? 1 : 0);
    };
    const expected = render(pathFor(fixture.left), pathFor(fixture.right));
    const actual = render(pathFor(fixture.result.path));
    let intersection = 0; let union = 0;
    for (let index = 0; index < expected.length; index++) {
      if (expected[index] && actual[index]) intersection++;
      if (expected[index] || actual[index]) union++;
    }
    return { iou: intersection / union,
      holeAlpha: actual[(12 * 20 + 10) * 480 + (12 * 20 + 10)] };
  });
  expect(result.iou).toBeGreaterThanOrEqual(0.999);
  expect(result.holeAlpha).toBe(0);
});

test('S-02 curved Boolean output matches Canvas compositing', async ({ page }) => {
  await page.goto(baseUrl);
  const scores = await page.evaluate(async () => {
    type Point = [number, number];
    type Subpath = { start: Point; segments: Array<{ k: 'L' | 'Q' | 'C'; to: Point; c?: Point; c1?: Point; c2?: Point }>; closed: boolean };
    type Result = { operations: Record<string, { path: Subpath[] | null; diagnostics: unknown[] }>;
      left: Subpath[]; right: Subpath[]; inputsUnchanged: boolean };
    const result = await new Promise<Result>((resolve, reject) => {
      const worker = new Worker('/worker.js', { type: 'module' });
      worker.onmessage = event => { worker.terminate(); resolve(event.data); };
      worker.onerror = event => { worker.terminate(); reject(new Error(event.message)); };
      worker.postMessage({ case: 'curved' });
    });
    if (!result.inputsUnchanged) throw new Error('Boolean mutated its inputs');
    const pathFor = (subpaths: Subpath[]): Path2D => {
      const path = new Path2D();
      for (const subpath of subpaths) {
        path.moveTo(...subpath.start);
        for (const segment of subpath.segments) {
          if (segment.k === 'L') path.lineTo(...segment.to);
          else if (segment.k === 'Q') path.quadraticCurveTo(...segment.c!, ...segment.to);
          else path.bezierCurveTo(...segment.c1!, ...segment.c2!, ...segment.to);
        }
        if (subpath.closed) path.closePath();
      }
      return path;
    };
    const raster = (first: Path2D, second?: Path2D, mode: GlobalCompositeOperation = 'source-over'): Uint8Array => {
      const canvas = document.createElement('canvas'); canvas.width = 600; canvas.height = 500;
      const context = canvas.getContext('2d')!;
      context.translate(50, 50); context.scale(20, 20);
      context.fill(first);
      if (second) { context.globalCompositeOperation = mode; context.fill(second); }
      const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
      return Uint8Array.from({ length: canvas.width * canvas.height }, (_, index) => rgba[index * 4 + 3]! > 127 ? 1 : 0);
    };
    const modes: Record<string, GlobalCompositeOperation> = {
      union: 'source-over', subtract: 'destination-out', intersect: 'source-in', exclude: 'xor',
    };
    return Object.fromEntries(Object.entries(modes).map(([name, mode]) => {
      const output = result.operations[name]!;
      if (output.path === null || output.diagnostics.length) throw new Error(`Boolean failed: ${name}`);
      const expected = raster(pathFor(result.left), pathFor(result.right), mode);
      const actual = raster(pathFor(output.path));
      let intersection = 0; let union = 0;
      for (let index = 0; index < expected.length; index++) {
        if (expected[index] && actual[index]) intersection++;
        if (expected[index] || actual[index]) union++;
      }
      return [name, union === 0 ? 1 : intersection / union];
    }));
  });
  for (const [operation, iou] of Object.entries(scores)) expect(iou, operation).toBeGreaterThanOrEqual(0.999);
});

test('S-02 thin overlap and nested-hole Booleans meet raster IoU in the worker', async ({ page }) => {
  await page.goto(baseUrl);
  const scores = await page.evaluate(async () => {
    type Point = [number, number];
    type Subpath = { start: Point; segments: Array<{ k: 'L' | 'Q' | 'C'; to: Point; c?: Point; c1?: Point; c2?: Point }>; closed: boolean };
    type Result = { operations: Record<string, { path: Subpath[] | null; diagnostics: unknown[] }>;
      left: Subpath[]; right: Subpath[] };
    const pathFor = (subpaths: Subpath[]): Path2D => {
      const path = new Path2D();
      for (const subpath of subpaths) {
        path.moveTo(...subpath.start);
        for (const segment of subpath.segments) {
          if (segment.k === 'L') path.lineTo(...segment.to);
          else if (segment.k === 'Q') path.quadraticCurveTo(...segment.c!, ...segment.to);
          else path.bezierCurveTo(...segment.c1!, ...segment.c2!, ...segment.to);
        }
        if (subpath.closed) path.closePath();
      }
      return path;
    };
    const occupancy = (first: Path2D, scale: number, width: number, height: number,
      second?: Path2D, mode: GlobalCompositeOperation = 'source-over'): Uint8Array => {
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const context = canvas.getContext('2d')!;
      context.scale(scale, scale);
      context.fill(first);
      if (second) { context.globalCompositeOperation = mode; context.fill(second); }
      const rgba = context.getImageData(0, 0, canvas.width, canvas.height).data;
      return Uint8Array.from({ length: canvas.width * canvas.height }, (_, index) => rgba[index * 4 + 3]! > 127 ? 1 : 0);
    };
    const modes: Record<string, GlobalCompositeOperation> = {
      union: 'source-over', subtract: 'destination-out', intersect: 'source-in', exclude: 'xor',
    };
    return Object.fromEntries(await Promise.all(['thin-overlap', 'nested-hole'].map(async caseName => {
      const fixture = await new Promise<Result>((resolve, reject) => {
        const worker = new Worker('/worker.js', { type: 'module' });
        worker.onmessage = event => { worker.terminate(); resolve(event.data); };
        worker.onerror = event => { worker.terminate(); reject(new Error(event.message)); };
        worker.postMessage({ case: caseName });
      });
      const scale = caseName === 'thin-overlap' ? 100 : 20;
      const width = caseName === 'thin-overlap' ? 2100 : 550;
      const height = caseName === 'thin-overlap' ? 1100 : 450;
      const scores = Object.fromEntries(Object.entries(modes).map(([name, mode]) => {
        const output = fixture.operations[name]!;
        if (output.path === null || output.diagnostics.length) throw new Error(`Boolean failed: ${caseName}/${name}`);
        const expected = occupancy(pathFor(fixture.left), scale, width, height, pathFor(fixture.right), mode);
        const actual = occupancy(pathFor(output.path), scale, width, height);
        let intersection = 0; let union = 0;
        for (let index = 0; index < expected.length; index++) {
          if (expected[index] && actual[index]) intersection++;
          if (expected[index] || actual[index]) union++;
        }
        return [name, union === 0 ? 1 : intersection / union];
      }));
      return [caseName, scores];
    })));
  }) as Record<string, Record<string, number>>;
  for (const [caseName, operations] of Object.entries(scores)) {
    for (const [operation, iou] of Object.entries(operations)) expect(iou, `${caseName}/${operation}`).toBeGreaterThanOrEqual(0.999);
  }
});

// Recorded limitation (docs/S02_BOOLEAN_GATE.md): a 0.2-unit-wide curved lens. Its boundary is within 6.6e-5 units of the
// input curves (vector check in packages/geometry-paper/src/corpus.test.ts), but at any framing where the lens is many
// pixels wide the 0.001 output quantum and curve re-parameterization flip edge pixels. It is not counted as passing 0.999.
const RECORDED_RASTER_LIMITATIONS: Record<string, number> = { 'shallow-circle-crossing/intersect': 0.998 };

test('S-02 full geometry corpus meets raster IoU or returns stable diagnostics', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto(baseUrl);
  const report = await page.evaluate(async () => {
    type Point = [number, number];
    type Matrix = [number, number, number, number, number, number];
    type Subpath = { start: Point; segments: Array<{ k: 'L' | 'Q' | 'C'; to: Point; c?: Point; c1?: Point; c2?: Point }>; closed: boolean };
    type Fixture = { name: string; left: Subpath[]; right: Subpath[]; leftFillRule?: CanvasFillRule; rightFillRule?: CanvasFillRule;
      leftSource?: { path: Subpath[]; matrix: Matrix }; rightSource?: { path: Subpath[]; matrix: Matrix }; expectDiagnostic?: string };
    type Result = { path: Subpath[] | null; diagnostics: Array<{ code: string; severity: string }> };
    const data = await new Promise<{ fixtures: Fixture[]; results: Array<Record<string, Result>>; collapsed: Result;
      elapsedMs: number; inputsUnchanged: boolean }>((resolve, reject) => {
      const worker = new Worker('/worker.js', { type: 'module' });
      worker.onmessage = event => { worker.terminate(); resolve(event.data); };
      worker.onerror = event => { worker.terminate(); reject(new Error(event.message)); };
      worker.postMessage({ case: 'corpus' });
    });
    const size = 2048;
    const points = (subpaths: Subpath[]): Point[] => subpaths.flatMap(subpath => [subpath.start,
      ...subpath.segments.flatMap(segment => [segment.c, segment.c1, segment.c2, segment.to].filter((point): point is Point => !!point))]);
    // Map in double precision before Canvas sees coordinates, so large-coordinate fixtures are not judged at float32 precision.
    const pathFor = (subpaths: Subpath[], map: (point: Point) => Point): Path2D => {
      const path = new Path2D();
      for (const subpath of subpaths) {
        path.moveTo(...map(subpath.start));
        for (const segment of subpath.segments) {
          if (segment.k === 'L') path.lineTo(...map(segment.to));
          else if (segment.k === 'Q') path.quadraticCurveTo(...map(segment.c!), ...map(segment.to));
          else path.bezierCurveTo(...map(segment.c1!), ...map(segment.c2!), ...map(segment.to));
        }
        if (subpath.closed) path.closePath();
      }
      return path;
    };
    const canvas = document.createElement('canvas'); canvas.width = size; canvas.height = size;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const alpha = (draw: (context: CanvasRenderingContext2D) => void): Uint8Array => {
      context.globalCompositeOperation = 'source-over';
      context.clearRect(0, 0, size, size);
      draw(context);
      const rgba = context.getImageData(0, 0, size, size).data;
      const output = new Uint8Array(size * size);
      for (let index = 0; index < output.length; index++) output[index] = rgba[index * 4 + 3]!;
      return output;
    };
    // Reference: each operand is rasterized alone and the Boolean is applied per pixel to its alpha > 127 occupancy.
    // Unlike Canvas compositing, this is exact on shared and coincident edges (source-in multiplies edge coverage,
    // so a coincident-edge intersection would be judged against a shrunken reference).
    // A gross error is a pixel where both operands are fully decided (alpha 0 or 255) and the output is fully the opposite.
    const combine: Record<string, (l: boolean, r: boolean) => boolean> = {
      union: (l, r) => l || r, subtract: (l, r) => l && !r, intersect: (l, r) => l && r, exclude: (l, r) => l !== r,
    };
    const compare = (op: string, left: Uint8Array, right: Uint8Array, actual: Uint8Array): { iou: number; grossErrors: number } => {
      let intersection = 0; let union = 0; let grossErrors = 0;
      for (let index = 0; index < actual.length; index++) {
        const e = combine[op]!(left[index]! > 127, right[index]! > 127); const a = actual[index]! > 127;
        if (e && a) intersection++;
        if (e || a) union++;
        const decided = (left[index] === 0 || left[index] === 255) && (right[index] === 0 || right[index] === 255);
        if (decided && actual[index] === (e ? 0 : 255)) grossErrors++;
      }
      return { iou: union === 0 ? 1 : intersection / union, grossErrors };
    };
    const scores: Record<string, number> = {};
    const failures: string[] = [];
    type Box = [number, number, number, number];
    const boxOf = (subpaths: Subpath[]): Box => {
      const all = points(subpaths);
      return [Math.min(...all.map(point => point[0])), Math.min(...all.map(point => point[1])),
        Math.max(...all.map(point => point[0])), Math.max(...all.map(point => point[1]))];
    };
    const hull = (a: Box, b: Box): Box => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
    data.fixtures.forEach((fixture, index) => {
      for (const op of Object.keys(combine)) {
        const result = data.results[index]![op]!;
        const key = `${fixture.name}/${op}`;
        if (fixture.expectDiagnostic) {
          if (result.path !== null || result.diagnostics.length !== 1 || result.diagnostics[0]!.code !== fixture.expectDiagnostic) failures.push(key);
          continue;
        }
        if (result.path === null || result.diagnostics.length) { failures.push(`${key}: ${JSON.stringify(result.diagnostics)}`); continue; }
        // Frame each check on a box that provably contains both the exact result and the output: union/exclude lie in
        // the operands' hull, subtract in the left box, intersect in the overlap of both boxes. The frame is scaled
        // per axis to fill the canvas (an affine map, so Booleans commute with it) to keep thin results many pixels wide.
        const left = boxOf(fixture.left); const right = boxOf(fixture.right);
        const exact: Box = op === 'subtract' ? left : op === 'intersect'
          ? [Math.max(left[0], right[0]), Math.max(left[1], right[1]), Math.min(left[2], right[2]), Math.min(left[3], right[3])] : hull(left, right);
        const [minX, minY, maxX, maxY] = result.path.length ? hull(exact, boxOf(result.path)) : exact;
        const scaleX = size * 0.9 / Math.max(maxX - minX, 1e-9); const scaleY = size * 0.9 / Math.max(maxY - minY, 1e-9);
        // Sub-pixel offsets keep axis-aligned and 45-degree edges off pixel centers, where alpha sits exactly at the
        // 127/128 occupancy threshold and the decision is a rasterizer coin flip rather than a geometric difference.
        const view = ([x, y]: Point): Point => [(x - minX) * scaleX + size * 0.05 + 0.37, (y - minY) * scaleY + size * 0.05 + 0.21];
        const operand = (path: Subpath[], source?: { path: Subpath[]; matrix: Matrix }): Path2D => {
          if (!source) return pathFor(path, view);
          const [a, b, c, d, e, f] = source.matrix;
          return pathFor(source.path, ([x, y]) => view([a * x + c * y + e, b * x + d * y + f]));
        };
        const leftAlpha = alpha(context => context.fill(operand(fixture.left, fixture.leftSource), fixture.leftFillRule ?? 'nonzero'));
        const rightAlpha = alpha(context => context.fill(operand(fixture.right, fixture.rightSource), fixture.rightFillRule ?? 'nonzero'));
        const output = pathFor(result.path, view);
        for (const rule of ['nonzero', 'evenodd'] as const) {
          const { iou, grossErrors } = compare(op, leftAlpha, rightAlpha, alpha(context => context.fill(output, rule)));
          scores[key] = Math.min(scores[key] ?? 1, iou);
          if (grossErrors) failures.push(`${key}/${rule}: ${grossErrors} gross pixel errors`);
        }
      }
    });
    return { scores, failures, collapsed: data.collapsed, elapsedMs: data.elapsedMs, inputsUnchanged: data.inputsUnchanged,
      fixtureCount: data.fixtures.length };
  });
  expect(report.inputsUnchanged).toBe(true);
  const below = Object.entries(report.scores).filter(([key, score]) => score < (RECORDED_RASTER_LIMITATIONS[key] ?? 0.999));
  expect({ failures: report.failures, below }).toEqual({ failures: [], below: [] });
  expect(report.collapsed).toEqual({ path: null, diagnostics: [{ code: 'boolean.unsupported-geometry', severity: 'error' }] });
  expect(Object.keys(report.scores).length).toBeGreaterThanOrEqual(4 * 30);
  const gated = Object.entries(report.scores).filter(([key]) => !(key in RECORDED_RASTER_LIMITATIONS)).map(([, score]) => score);
  console.log(`S-02 corpus: ${report.fixtureCount} fixtures, ${Object.keys(report.scores).length} raster checks, min gated IoU ${
    Math.min(...gated).toFixed(5)}, limited ${JSON.stringify(Object.fromEntries(Object.keys(RECORDED_RASTER_LIMITATIONS)
    .map(key => [key, report.scores[key]?.toFixed(5)])))}, Boolean time ${report.elapsedMs.toFixed(0)} ms`);
});
