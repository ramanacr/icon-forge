import { describe, expect, it } from 'vitest';
import { isPaperDistImporter, toPosixPath } from '../path-util.mjs';

describe('build path helpers', () => {
  it('matches the paper dist importer with POSIX and Windows separators', () => {
    expect(isPaperDistImporter('/repo/node_modules/paper/dist/paper-core.js')).toBe(true);
    expect(isPaperDistImporter('C:\\repo\\node_modules\\.pnpm\\paper@0.12.18\\node_modules\\paper\\dist\\paper-core.js')).toBe(true);
    expect(isPaperDistImporter('C:\\repo\\node_modules\\other\\dist\\x.js')).toBe(false);
    expect(toPosixPath('a\\b/c')).toBe('a/b/c');
  });
});
