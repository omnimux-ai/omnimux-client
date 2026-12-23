export interface MarkerLayoutInput {
  id: string;
  time: number;
  label: string;
}

export interface MarkerLabelLayoutOptions {
  pixelsPerSecond: number;
  maxRows?: number;
  rowHeightPx?: number;
  rowGapPx?: number;
  padY?: number;
  minGapPx?: number;
  minWidthPx?: number;
  maxWidthPx?: number;
  originX?: number;
}

export interface MarkerLabelPlacement {
  id: string;
  row: number;
  left: number;
  top: number;
  width: number;
  height: number;
  desiredWidth: number;
  compact: boolean;
}

export interface MarkerStripLayout {
  placements: Map<string, MarkerLabelPlacement>;
  rowCount: number;
  stripHeight: number;
}

const FULL_WIDTH_CHAR_RE =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/;

function estimateLabelWidthPx(
  label: string,
  minWidthPx: number,
  maxWidthPx: number,
): number {
  let width = 24;
  for (const ch of label) {
    width += FULL_WIDTH_CHAR_RE.test(ch) ? 9.5 : 6;
  }
  return Math.max(minWidthPx, Math.min(maxWidthPx, Math.ceil(width)));
}

/**
 * Assigns each timeline marker pill to a horizontal lane inside the sticky
 * marker strip and clamps neighbouring widths so labels never overlap or clip
 * past the left edge at t = 0.
 */
export function computeMarkerLabelLayouts(
  markers: readonly MarkerLayoutInput[],
  options: MarkerLabelLayoutOptions,
): MarkerStripLayout {
  const placements = new Map<string, MarkerLabelPlacement>();
  if (markers.length === 0) {
    return { placements, rowCount: 0, stripHeight: 0 };
  }

  const pixelsPerSecond = options.pixelsPerSecond > 0 ? options.pixelsPerSecond : 1;
  const maxRows = Math.max(1, options.maxRows ?? 3);
  const rowHeightPx = options.rowHeightPx ?? 18;
  const rowGapPx = options.rowGapPx ?? 2;
  const padY = options.padY ?? 3;
  const minGapPx = Math.max(0, options.minGapPx ?? 4);
  const minWidthPx = options.minWidthPx ?? 28;
  const maxWidthPx = Math.max(minWidthPx, options.maxWidthPx ?? 180);
  const originX = options.originX ?? 0;

  interface DraftItem {
    id: string;
    left: number;
    desiredWidth: number;
    row: number;
  }

  const sorted: DraftItem[] = markers
    .filter((marker) => Number.isFinite(marker.time))
    .map((marker) => ({
      id: marker.id,
      left: Math.max(0, marker.time * pixelsPerSecond + originX),
      desiredWidth: estimateLabelWidthPx(marker.label, minWidthPx, maxWidthPx),
      row: 0,
    }))
    .sort((a, b) => a.left - b.left || a.id.localeCompare(b.id));

  if (sorted.length === 0) {
    return { placements, rowCount: 0, stripHeight: 0 };
  }

  const rows: DraftItem[][] = [];
  for (const item of sorted) {
    let chosenRow = -1;
    for (let r = 0; r < maxRows; r++) {
      const row = rows[r];
      const prev = row?.[row.length - 1];
      if (!prev || prev.left + prev.desiredWidth + minGapPx <= item.left) {
        chosenRow = r;
        break;
      }
    }
    if (chosenRow === -1) {
      // All rows occupied: choose the row whose previous label starts earliest
      // so the previous pill keeps the widest readable span before clamping.
      let earliestPrevLeft = Infinity;
      chosenRow = 0;
      for (let r = 0; r < maxRows; r++) {
        const prev = rows[r][rows[r].length - 1];
        if (prev.left < earliestPrevLeft) {
          earliestPrevLeft = prev.left;
          chosenRow = r;
        }
      }
    }
    item.row = chosenRow;
    if (!rows[chosenRow]) rows[chosenRow] = [];
    rows[chosenRow].push(item);
  }

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;
    for (let i = 0; i < row.length; i++) {
      const curr = row[i];
      const next = row[i + 1];
      const maxAllowed = next
        ? Math.max(0, next.left - curr.left - minGapPx)
        : curr.desiredWidth;
      const width = Math.min(curr.desiredWidth, maxAllowed);
      placements.set(curr.id, {
        id: curr.id,
        row: r,
        left: curr.left,
        top: padY + r * (rowHeightPx + rowGapPx),
        width,
        height: rowHeightPx,
        desiredWidth: curr.desiredWidth,
        compact: width < minWidthPx,
      });
    }
  }

  const rowCount = rows.length;
  const stripHeight =
    padY * 2 + rowCount * rowHeightPx + (rowCount - 1) * rowGapPx;
  return { placements, rowCount, stripHeight };
}
