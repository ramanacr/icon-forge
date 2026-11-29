import { describe, expect, it } from 'vitest';
import { PaperGeometryEngine } from './index.js';
import { booleanCorpus, COLLAPSED_INTERSECTION, OPERATIONS } from './corpus.js';

const engine = new PaperGeometryEngine();

describe('S-02 Boolean corpus (structural; raster gate lives in tests/geometry/s02.pw.ts)', () => {
  it('covers every FIXTURE_CORPUS geometry family', () => {
    const families = new Set(booleanCorpus().map(fixture => fixture.family));
    for (const family of ['rect-circle-overlap', 'nested-holes', 'touching-edges', 'coincident-edges', 'compound-path',
      'open-path-rejected', 'self-intersection', 'tiny-segments', 'large-coordinates', 'transformed-groups', 'evenodd-vs-nonzero']) {
      expect(families, family).toContain(family);
    }
  });

  for (const fixture of booleanCorpus()) {
    it(fixture.name, () => {
      const before = JSON.stringify(fixture);
      for (const op of OPERATIONS) {
        const options = { leftFillRule: fixture.leftFillRule, rightFillRule: fixture.rightFillRule };
        const result = engine.boolean(fixture.left, fixture.right, op, options);
        if (fixture.expectDiagnostic) {
          expect(result, op).toEqual({ path: null, diagnostics: [{ code: fixture.expectDiagnostic, severity: 'error' }] });
          continue;
        }
        expect(result.diagnostics, op).toEqual([]);
        expect(result.path, op).not.toBeNull();
        for (const subpath of result.path!) {
          expect(subpath.closed).toBe(true);
          const coordinates = [subpath.start, ...subpath.segments.flatMap(segment => segment.k === 'L' ? [segment.to]
            : segment.k === 'Q' ? [segment.c, segment.to] : [segment.c1, segment.c2, segment.to])].flat();
          for (const value of coordinates) expect(Math.abs(value * 1000 - Math.round(value * 1000))).toBeLessThan(1e-6);
        }
        // Deterministic: the same inputs yield byte-identical canonical output.
        expect(JSON.stringify(engine.boolean(fixture.left, fixture.right, op, options))).toBe(JSON.stringify(result));
      }
      expect(JSON.stringify(fixture)).toBe(before);
    });
  }

  it('keeps the thin curved lens boundary within half a quantum of the input curves', () => {
    type P = [number, number];
    const fixture = booleanCorpus().find(candidate => candidate.name === 'shallow-circle-crossing')!;
    const sample = (path: typeof fixture.left, steps: number): P[] => path.flatMap(subpath => {
      let from = subpath.start; const output: P[] = [];
      for (const segment of subpath.segments) {
        for (let index = 0; index <= steps; index++) {
          const t = index / steps; const u = 1 - t;
          if (segment.k === 'C') {
            output.push([0, 1].map(axis => u * u * u * from[axis]! + 3 * u * u * t * segment.c1[axis]!
              + 3 * u * t * t * segment.c2[axis]! + t * t * t * segment.to[axis]!) as P);
          } else output.push([from[0] + (segment.to[0] - from[0]) * t, from[1] + (segment.to[1] - from[1]) * t]);
        }
        from = segment.to;
      }
      return output;
    });
    const result = engine.boolean(fixture.left, fixture.right, 'intersect');
    // Only the input curve stretches near the lens matter; sample them densely.
    const reference = sample([...fixture.left, ...fixture.right], 20000).filter(([x]) => x > 19.7 && x < 20.1);
    let worst = 0;
    for (const [x, y] of sample(result.path!, 100)) {
      let best = Infinity;
      for (const [rx, ry] of reference) best = Math.min(best, Math.hypot(x - rx, y - ry));
      worst = Math.max(worst, best);
    }
    expect(worst).toBeLessThan(0.0005);
  });

  it('diagnoses an intersection that collapses below coordinate quantum', () => {
    expect(engine.boolean(COLLAPSED_INTERSECTION.left, COLLAPSED_INTERSECTION.right, 'intersect'))
      .toEqual({ path: null, diagnostics: [{ code: 'boolean.unsupported-geometry', severity: 'error' }] });
    expect(engine.boolean(COLLAPSED_INTERSECTION.left, COLLAPSED_INTERSECTION.right, 'union').diagnostics).toEqual([]);
  });
});
