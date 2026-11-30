import { describe, expect, it } from 'vitest';
import { LIVE_THUMBNAIL_LIMIT, overviewWindow } from './overview-window.js';

describe('overview windowing', () => {
  it('renders everything for a small set', () => {
    const window = overviewWindow(10, 0, 800, 600);
    expect([window.start, window.end, window.padTop, window.padBottom]).toEqual([0, 10, 0, 0]);
  });

  it('never exceeds the live thumbnail limit, even for tall viewports and 5,000 icons', () => {
    for (const [width, height, top] of [[300, 4000, 0], [1600, 20000, 60_000], [116, 100_000, 0]] as const) {
      const window = overviewWindow(5000, top, width, height);
      expect(window.end - window.start).toBeLessThanOrEqual(LIVE_THUMBNAIL_LIMIT);
    }
  });

  it('keeps scroll height constant and covers the scrolled position', () => {
    const count = 500;
    const heights = new Set<number>();
    for (const top of [0, 1000, 5000, 20_000, 1e9]) {
      const window = overviewWindow(count, top, 800, 600);
      heights.add(window.padTop + window.padBottom
        + Math.ceil((window.end - window.start) / window.columns) * 212);
      expect(window.end).toBeLessThanOrEqual(count);
      if (top <= 5000) expect(window.start <= Math.floor(top / 212) * window.columns).toBe(true);
    }
    expect(heights.size).toBe(1);
  });

  it('handles empty sets', () => {
    expect(overviewWindow(0, 0, 800, 600)).toMatchObject({ start: 0, end: 0, totalRows: 0, padBottom: 0 });
  });
});
