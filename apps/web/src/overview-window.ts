/** Windowing math for the virtualized set overview (BB: ≤ 300 live SVG thumbnails). Pure and DOM-free. */
export const LIVE_THUMBNAIL_LIMIT = 300;
export const CARD_WIDTH = 116;
/** Selection row (32) above the 200 px card, so the checkbox never overlaps another target (WCAG 2.2 target size). */
export const CARD_HEIGHT = 232;
export const GRID_GAP = 12;

export interface OverviewWindow {
  columns: number;
  totalRows: number;
  /** Inclusive start, exclusive end indices into the filtered list. */
  start: number;
  end: number;
  padTop: number;
  padBottom: number;
}

export function overviewWindow(count: number, scrollTop: number, viewportWidth: number, viewportHeight: number,
  overscanRows = 2): OverviewWindow {
  const columns = Math.max(1, Math.floor((viewportWidth + GRID_GAP) / (CARD_WIDTH + GRID_GAP)));
  const rowHeight = CARD_HEIGHT + GRID_GAP;
  const totalRows = Math.ceil(count / columns);
  const firstRow = Math.min(Math.max(0, Math.floor(scrollTop / rowHeight) - overscanRows), Math.max(0, totalRows - 1));
  const visibleRows = Math.ceil(Math.max(viewportHeight, rowHeight) / rowHeight) + overscanRows * 2;
  const maxRows = Math.max(1, Math.floor(LIVE_THUMBNAIL_LIMIT / columns));
  const lastRow = Math.min(totalRows, firstRow + Math.min(visibleRows, maxRows));
  return { columns, totalRows, start: Math.min(count, firstRow * columns), end: Math.min(count, lastRow * columns),
    padTop: firstRow * rowHeight, padBottom: Math.max(0, (totalRows - lastRow) * rowHeight) };
}
