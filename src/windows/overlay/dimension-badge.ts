import { SelectionRect } from '../../lib/window-snap';

export interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type DimensionBadgePlacement =
  | 'top'
  | 'bottom'
  | 'right'
  | 'left'
  | 'inside-corner';

export interface DimensionBadgeLayout {
  left: number;
  top: number;
  placement: DimensionBadgePlacement;
  translucent: boolean;
  faded: boolean;
}

export interface ComputeDimensionBadgeInput {
  selection: SelectionRect;
  viewport: { width: number; height: number };
  badgeSize?: { width: number; height: number };
  toolbarRect?: RectBox | null;
  cursor?: { x: number; y: number } | null;
}

export const DIMENSION_BADGE_GAP = 8;
export const DIMENSION_BADGE_OUTSIDE_CLEARANCE = 12;
export const DIMENSION_BADGE_EDGE_MARGIN = 8;
export const DEFAULT_DIMENSION_BADGE_SIZE = { width: 118, height: 24 };

export const ANNOTATION_TOOLBAR_WIDTH = 598;
export const ANNOTATION_TOOLBAR_HEIGHT_COMPACT = 44;
export const ANNOTATION_TOOLBAR_HEIGHT_EXPANDED = 80;

function clamp(val: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(val, max));
}

export function rectsOverlap(a: RectBox, b: RectBox, pad = 4): boolean {
  return (
    a.x < b.x + b.width + pad &&
    a.x + a.width + pad > b.x &&
    a.y < b.y + b.height + pad &&
    a.y + a.height + pad > b.y
  );
}

export function computeAnnotationToolbarRect(
  desiredX: number,
  desiredY: number,
  viewportWidth: number,
  viewportHeight: number,
  expanded: boolean,
): RectBox {
  const width = Math.min(ANNOTATION_TOOLBAR_WIDTH, Math.max(240, viewportWidth - 24));
  const height = expanded
    ? ANNOTATION_TOOLBAR_HEIGHT_EXPANDED
    : ANNOTATION_TOOLBAR_HEIGHT_COMPACT;
  const x = clamp(desiredX, 12, viewportWidth - width - 12);
  const y = clamp(desiredY, 12, viewportHeight - Math.max(92, height + 12));
  return { x, y, width, height };
}

export function estimateDimensionBadgeWidth(label: string): number {
  // Approximate tabular-nums 11px pill width including horizontal padding
  return Math.max(96, Math.round(label.length * 7.2 + 22));
}

function isCursorNearRect(
  cursor: { x: number; y: number } | null | undefined,
  rect: RectBox,
  proximity = 32,
): boolean {
  if (!cursor) return false;
  return (
    cursor.x >= rect.x - proximity &&
    cursor.x <= rect.x + rect.width + proximity &&
    cursor.y >= rect.y - proximity &&
    cursor.y <= rect.y + rect.height + proximity
  );
}

function fitsInViewport(
  x: number,
  y: number,
  w: number,
  h: number,
  viewport: { width: number; height: number },
): boolean {
  return (
    x >= DIMENSION_BADGE_EDGE_MARGIN &&
    y >= DIMENSION_BADGE_EDGE_MARGIN / 2 &&
    x + w <= viewport.width - DIMENSION_BADGE_EDGE_MARGIN &&
    y + h <= viewport.height - DIMENSION_BADGE_EDGE_MARGIN / 2
  );
}

function pickNonOverlappingCandidate(
  candidates: Array<{ left: number; top: number }>,
  badgeW: number,
  badgeH: number,
  viewport: { width: number; height: number },
  toolbarRect: RectBox | null | undefined,
): { left: number; top: number } | null {
  for (const cand of candidates) {
    if (!fitsInViewport(cand.left, cand.top, badgeW, badgeH, viewport)) {
      continue;
    }
    const box: RectBox = { x: cand.left, y: cand.top, width: badgeW, height: badgeH };
    if (!toolbarRect || !rectsOverlap(box, toolbarRect, 6)) {
      return cand;
    }
  }
  return null;
}

/**
 * Computes the screen position for the pixel-dimension capsule so it NEVER occludes
 * the active capture selection whenever outside space exists:
 * 1. Default: strictly outside above selection (`top = selection.y - badgeH - 8`).
 * 2. Top edge tight (`selection.y < badgeH + 12`): outside below selection, avoiding toolbar.
 * 3. Top & bottom tight: outside right or left of selection, avoiding toolbar.
 * 4. Near-fullscreen (no outside margin on any side): translucent inside corner that
 *    auto-avoids / fades when the pointer approaches.
 */
export function computeDimensionBadgeLayout({
  selection,
  viewport,
  badgeSize = DEFAULT_DIMENSION_BADGE_SIZE,
  toolbarRect = null,
  cursor = null,
}: ComputeDimensionBadgeInput): DimensionBadgeLayout {
  const badgeW = badgeSize.width;
  const badgeH = badgeSize.height;
  const maxLeft = Math.max(
    DIMENSION_BADGE_EDGE_MARGIN,
    viewport.width - badgeW - DIMENSION_BADGE_EDGE_MARGIN,
  );
  const maxTop = Math.max(
    DIMENSION_BADGE_EDGE_MARGIN,
    viewport.height - badgeH - DIMENSION_BADGE_EDGE_MARGIN,
  );

  // 1. Default: outside directly above selection
  if (selection.y >= badgeH + DIMENSION_BADGE_OUTSIDE_CLEARANCE) {
    const top = selection.y - badgeH - DIMENSION_BADGE_GAP;
    const candidates: Array<{ left: number; top: number }> = [
      { left: clamp(selection.x, DIMENSION_BADGE_EDGE_MARGIN, maxLeft), top },
      {
        left: clamp(selection.x + selection.w - badgeW, DIMENSION_BADGE_EDGE_MARGIN, maxLeft),
        top,
      },
    ];
    if (toolbarRect) {
      candidates.push(
        { left: toolbarRect.x - badgeW - DIMENSION_BADGE_GAP, top },
        { left: toolbarRect.x + toolbarRect.width + DIMENSION_BADGE_GAP, top },
      );
    }
    const chosen = pickNonOverlappingCandidate(candidates, badgeW, badgeH, viewport, toolbarRect);
    if (chosen) {
      return {
        left: chosen.left,
        top: chosen.top,
        placement: 'top',
        translucent: false,
        faded: false,
      };
    }
  }

  // 2. Top edge lacks clearance -> place outside directly below selection (avoiding toolbar)
  const bottomSpace = viewport.height - (selection.y + selection.h);
  if (bottomSpace >= badgeH + DIMENSION_BADGE_OUTSIDE_CLEARANCE) {
    const baseTop = selection.y + selection.h + DIMENSION_BADGE_GAP;
    const candidates: Array<{ left: number; top: number }> = [
      { left: clamp(selection.x, DIMENSION_BADGE_EDGE_MARGIN, maxLeft), top: baseTop },
    ];
    if (toolbarRect) {
      candidates.push(
        { left: toolbarRect.x - badgeW - DIMENSION_BADGE_GAP, top: baseTop },
        { left: toolbarRect.x + toolbarRect.width + DIMENSION_BADGE_GAP, top: baseTop },
      );
    }
    candidates.push({
      left: clamp(selection.x + selection.w - badgeW, DIMENSION_BADGE_EDGE_MARGIN, maxLeft),
      top: baseTop,
    });
    if (toolbarRect) {
      const belowToolbarTop = toolbarRect.y + toolbarRect.height + DIMENSION_BADGE_GAP;
      candidates.push({
        left: clamp(selection.x, DIMENSION_BADGE_EDGE_MARGIN, maxLeft),
        top: belowToolbarTop,
      });
    }

    const chosen = pickNonOverlappingCandidate(candidates, badgeW, badgeH, viewport, toolbarRect);
    if (chosen) {
      return {
        left: chosen.left,
        top: chosen.top,
        placement: 'bottom',
        translucent: false,
        faded: false,
      };
    }
  }

  // 3. Top and bottom both tight -> try outside right, then outside left
  const rightSpace = viewport.width - (selection.x + selection.w);
  if (rightSpace >= badgeW + DIMENSION_BADGE_OUTSIDE_CLEARANCE) {
    const left = selection.x + selection.w + DIMENSION_BADGE_GAP;
    const candidates = [
      { left, top: clamp(selection.y, DIMENSION_BADGE_EDGE_MARGIN, maxTop) },
      { left, top: clamp(selection.y + selection.h - badgeH, DIMENSION_BADGE_EDGE_MARGIN, maxTop) },
      { left, top: DIMENSION_BADGE_EDGE_MARGIN },
    ];
    const chosen = pickNonOverlappingCandidate(candidates, badgeW, badgeH, viewport, toolbarRect);
    if (chosen) {
      return {
        left: chosen.left,
        top: chosen.top,
        placement: 'right',
        translucent: false,
        faded: false,
      };
    }
  }

  if (selection.x >= badgeW + DIMENSION_BADGE_OUTSIDE_CLEARANCE) {
    const left = selection.x - badgeW - DIMENSION_BADGE_GAP;
    const candidates = [
      { left, top: clamp(selection.y, DIMENSION_BADGE_EDGE_MARGIN, maxTop) },
      { left, top: clamp(selection.y + selection.h - badgeH, DIMENSION_BADGE_EDGE_MARGIN, maxTop) },
      { left, top: DIMENSION_BADGE_EDGE_MARGIN },
    ];
    const chosen = pickNonOverlappingCandidate(candidates, badgeW, badgeH, viewport, toolbarRect);
    if (chosen) {
      return {
        left: chosen.left,
        top: chosen.top,
        placement: 'left',
        translucent: false,
        faded: false,
      };
    }
  }

  // 4. Near-fullscreen fallback: translucent inside corner with pointer auto-avoid / fade
  const inset = 10;
  const corners: Array<{ left: number; top: number }> = [
    {
      left: clamp(selection.x + inset, DIMENSION_BADGE_EDGE_MARGIN, maxLeft),
      top: clamp(selection.y + inset, DIMENSION_BADGE_EDGE_MARGIN, maxTop),
    },
    {
      left: clamp(selection.x + selection.w - badgeW - inset, DIMENSION_BADGE_EDGE_MARGIN, maxLeft),
      top: clamp(selection.y + inset, DIMENSION_BADGE_EDGE_MARGIN, maxTop),
    },
    {
      left: clamp(selection.x + inset, DIMENSION_BADGE_EDGE_MARGIN, maxLeft),
      top: clamp(selection.y + selection.h - badgeH - inset, DIMENSION_BADGE_EDGE_MARGIN, maxTop),
    },
    {
      left: clamp(selection.x + selection.w - badgeW - inset, DIMENSION_BADGE_EDGE_MARGIN, maxLeft),
      top: clamp(selection.y + selection.h - badgeH - inset, DIMENSION_BADGE_EDGE_MARGIN, maxTop),
    },
  ];

  const nonToolbarCorners = toolbarRect
    ? corners.filter(
        (c) =>
          !rectsOverlap({ x: c.left, y: c.top, width: badgeW, height: badgeH }, toolbarRect, 6),
      )
    : corners;
  const pool = nonToolbarCorners.length > 0 ? nonToolbarCorners : corners;

  // Pick the first corner not near the pointer so the badge dodges out of the way.
  const clearOfCursor = pool.find(
    (c) => !isCursorNearRect(cursor, { x: c.left, y: c.top, width: badgeW, height: badgeH }),
  );
  const chosen = clearOfCursor ?? pool[0];
  const faded = isCursorNearRect(cursor, {
    x: chosen.left,
    y: chosen.top,
    width: badgeW,
    height: badgeH,
  });

  return {
    left: chosen.left,
    top: chosen.top,
    placement: 'inside-corner',
    translucent: true,
    faded,
  };
}
