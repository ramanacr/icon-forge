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

/** RGBA from rows of characters: each character maps to a `#rrggbb` colour, `.` (or anything unmapped) is transparent. */
export function pictureOf(rows: readonly string[], colors: Readonly<Record<string, string>>): { width: number; height: number; data: Uint8Array } {
  const width = rows[0]!.length;
  const data = new Uint8Array(width * rows.length * 4);
  rows.forEach((row, y) => [...row].forEach((character, x) => {
    const hex = colors[character];
    if (!hex) return;
    data.set([parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255], (y * width + x) * 4);
  }));
  return { width, height: rows.length, data };
}

/** A flat three-colour picture: bands of red, green and blue on an opaque white page (`bg`) or a transparent one. */
export function bands(bg: string | null, size = 24): { width: number; height: number; data: Uint8Array } {
  const rows: string[] = [];
  for (let y = 0; y < size; y++) {
    let row = '';
    for (let x = 0; x < size; x++) {
      const inside = x >= 3 && x < size - 3 && y >= 3 && y < size - 3;
      row += !inside ? 'w' : y < size / 3 + 1 ? 'r' : y < (2 * size) / 3 ? 'g' : 'b';
    }
    rows.push(row);
  }
  return pictureOf(rows, { r: '#d62839', g: '#2a9d8f', b: '#1f6feb', ...(bg ? { w: bg } : {}) });
}
