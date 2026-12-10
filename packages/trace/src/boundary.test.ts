import { describe, expect, it } from 'vitest';
import { extractLoops, neighbourhoodMajority, shoelace } from './boundary.js';
import type { BinaryMask } from './mask.js';
import { maskOf } from './test-fixtures.js';

/** Count of lattice edges separating foreground from background (each must appear in exactly one loop). */
function boundaryEdges(mask: BinaryMask): number {
  const at = (x: number, y: number): number => (x < 0 || y < 0 || x >= mask.width || y >= mask.height ? 0 : mask.bits[y * mask.width + x]!);
  let count = 0;
  for (let y = -1; y <= mask.height; y++) for (let x = -1; x <= mask.width; x++) {
    if (at(x, y) !== at(x + 1, y)) count++;
    if (at(x, y) !== at(x, y + 1)) count++;
  }
  return count;
}

describe('path decomposition', () => {
  it('traces a single pixel as one clockwise loop of area 1', () => {
    const [loop, ...rest] = extractLoops(maskOf(['...', '.#.', '...']), 'minority', 0);
    expect(rest).toEqual([]);
    expect(Array.from(loop!.xs)).toEqual([1, 2, 2, 1]);
    expect(Array.from(loop!.ys)).toEqual([1, 1, 2, 2]);
    expect([loop!.area, loop!.hole, loop!.parent]).toEqual([1, false, -1]);
  });

  it('finds holes and islands with their parents, all loops clockwise', () => {
    const mask = maskOf([
      '#######.',
      '#.....#.',
      '#.###.#.',
      '#.#.#.#.',
      '#.###.#.',
      '#.....#.',
      '#######.',
      '........',
      '......##',
    ]);
    const loops = extractLoops(mask, 'minority', 0);
    expect(loops.map(loop => [loop.hole, loop.parent, loop.area])).toEqual([
      [false, -1, 49], [true, 0, 25], [false, 1, 9], [true, 2, 1], [false, -1, 2],
    ]);
    for (const loop of loops) expect(shoelace(loop.xs, loop.ys)).toBeGreaterThan(0);
    expect(loops.reduce((sum, loop) => sum + loop.xs.length, 0)).toBe(boundaryEdges(mask));
  });

  it('resolves diagonal contacts by the ambiguity rule', () => {
    const mask = maskOf(['#.', '.#']);
    expect(extractLoops(mask, 'foreground', 0)).toHaveLength(1);
    expect(extractLoops(mask, 'background', 0)).toHaveLength(2);
    expect(extractLoops(mask, 'left', 0)).toHaveLength(1);
    expect(extractLoops(mask, 'right', 0)).toHaveLength(2);
    // Foreground is the minority around the contact, so `minority` connects it and `majority` separates.
    const sparse = maskOf(['......', '......', '..#...', '...#..', '......', '......']);
    expect(extractLoops(sparse, 'minority', 0)).toHaveLength(1);
    expect(extractLoops(sparse, 'majority', 0)).toHaveLength(2);
    // Background contact inside a solid block: the hole loop takes the same decision in original colours.
    const holes = maskOf(['######', '######', '##.###', '###.##', '######', '######']);
    expect(extractLoops(holes, 'foreground', 0).filter(loop => loop.hole)).toHaveLength(2);
    expect(extractLoops(holes, 'background', 0).filter(loop => loop.hole)).toHaveLength(1);
    expect(neighbourhoodMajority(holes.bits, 6, 6, 3, 3)).toBe(1);
  });

  it('drops speckles together with everything inside them', () => {
    const mask = maskOf([
      '#####...',
      '#...#.#.',
      '#.#.#...',
      '#...#...',
      '#####...',
    ]);
    expect(extractLoops(mask, 'minority', 0).map(loop => loop.area)).toEqual([25, 9, 1, 1]);
    expect(extractLoops(mask, 'minority', 2).map(loop => loop.area)).toEqual([25, 9]);
    // Dropping the hole (area 9) also drops the island inside it.
    expect(extractLoops(mask, 'minority', 10).map(loop => [loop.area, loop.parent])).toEqual([[25, -1]]);
  });

  it('handles shapes touching every border', () => {
    const loops = extractLoops(maskOf(['###', '#.#', '###']), 'minority', 0);
    expect(loops.map(loop => [loop.hole, loop.area])).toEqual([[false, 9], [true, 1]]);
    expect(Math.max(...loops[0]!.xs)).toBe(3);
  });
});
