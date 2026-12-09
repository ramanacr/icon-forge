import { describe, expect, it } from 'vitest';
import { endedUncleanly, exitMarker } from './session-marker.js';

describe('crash-recovery session marker', () => {
  it('records plain clean when nothing is pending and the pending revision otherwise', () => {
    expect(exitMarker(null)).toBe('clean');
    expect(exitMarker(7)).toBe('clean@7');
  });

  it('reports a tab that never reached pagehide (marker still open), whatever is stored', () => {
    expect(endedUncleanly('open', 0)).toBe(true);
    expect(endedUncleanly('open', 12)).toBe(true);
  });

  it('treats orderly exits and first runs as clean', () => {
    expect(endedUncleanly('clean', 5)).toBe(false);
    expect(endedUncleanly(null, 5)).toBe(false);
    expect(endedUncleanly('garbage', 5)).toBe(false);
  });

  it('an exit with a save in flight is clean once that save is stored, and a crash when it was lost', () => {
    expect(endedUncleanly('clean@6', 6)).toBe(false);
    expect(endedUncleanly('clean@6', 9)).toBe(false);
    expect(endedUncleanly('clean@6', 5)).toBe(true);
  });
});
