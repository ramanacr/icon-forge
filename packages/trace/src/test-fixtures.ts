// Test-only helpers shared by the colocated unit tests (not exported from the package entry).
import type { BinaryMask } from './mask.js';

/** '#' foreground, anything else background. */
export function maskOf(rows: readonly string[]): BinaryMask {
  const width = rows[0]!.length;
  return { width, height: rows.length, bits: Uint8Array.from(rows.join('').split('').map(c => (c === '#' ? 1 : 0))) };
}

/** Reproducible random mask from a small linear congruential generator. */
export function randomMask(seed: number, width: number, height: number, density: number): BinaryMask {
  let state = seed >>> 0;
  const bits = new Uint8Array(width * height);
  for (let index = 0; index < bits.length; index++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    bits[index] = state / 4294967296 < density ? 1 : 0;
  }
  return { width, height, bits };
}
