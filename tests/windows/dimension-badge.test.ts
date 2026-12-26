import { describe, expect, it } from 'vitest';
import {
  computeAnnotationToolbarRect,
  computeDimensionBadgeLayout,
  DEFAULT_DIMENSION_BADGE_SIZE,
  RectBox,
  rectsOverlap,
} from '../../src/windows/overlay/dimension-badge';

const VIEWPORT = { width: 1440, height: 900 };
const BADGE = DEFAULT_DIMENSION_BADGE_SIZE; // 118 x 24

function badgeRect(left: number, top: number): RectBox {
  return { x: left, y: top, width: BADGE.width, height: BADGE.height };
}

function selectionBox(s: { x: number; y: number; w: number; h: number }): RectBox {
  return { x: s.x, y: s.y, width: s.w, height: s.h };
}

describe('computeDimensionBadgeLayout', () => {
  it('places dimension badge strictly outside above a normal selection', () => {
    const selection = { x: 240, y: 180, w: 640, h: 360 };
    const toolbar = computeAnnotationToolbarRect(
      selection.x + selection.w - 560,
      selection.y + selection.h + 10,
      VIEWPORT.width,
      VIEWPORT.height,
      false,
    );

    const layout = computeDimensionBadgeLayout({
      selection,
      viewport: VIEWPORT,
      badgeSize: BADGE,
      toolbarRect: toolbar,
    });

    expect(layout.placement).toBe('top');
    expect(layout.left).toBe(selection.x);
    expect(layout.top).toBe(selection.y - BADGE.height - 8);
    expect(layout.translucent).toBe(false);
    expect(rectsOverlap(badgeRect(layout.left, layout.top), selectionBox(selection), 0)).toBe(false);
    expect(rectsOverlap(badgeRect(layout.left, layout.top), toolbar, 0)).toBe(false);
  });

  it('moves dimension badge outside below a top-touching selection without overlapping toolbar', () => {
    // Wide top-touching selection
    const wideSel = { x: 120, y: 0, w: 900, h: 280 };
    const wideToolbar = computeAnnotationToolbarRect(
      wideSel.x + wideSel.w - 560,
      wideSel.y + wideSel.h + 10,
      VIEWPORT.width,
      VIEWPORT.height,
      false,
    );
    const wideLayout = computeDimensionBadgeLayout({
      selection: wideSel,
      viewport: VIEWPORT,
      badgeSize: BADGE,
      toolbarRect: wideToolbar,
    });

    expect(wideLayout.placement).toBe('bottom');
    expect(wideLayout.top).toBeGreaterThanOrEqual(wideSel.y + wideSel.h + 8);
    expect(rectsOverlap(badgeRect(wideLayout.left, wideLayout.top), selectionBox(wideSel), 0)).toBe(
      false,
    );
    expect(rectsOverlap(badgeRect(wideLayout.left, wideLayout.top), wideToolbar, 0)).toBe(false);

    // Narrow top-touching selection where default left-aligned badge would collide with toolbar
    const narrowSel = { x: 400, y: 6, w: 320, h: 220 };
    const narrowToolbar = computeAnnotationToolbarRect(
      narrowSel.x + narrowSel.w - 560,
      narrowSel.y + narrowSel.h + 10,
      VIEWPORT.width,
      VIEWPORT.height,
      true,
    );
    const narrowLayout = computeDimensionBadgeLayout({
      selection: narrowSel,
      viewport: VIEWPORT,
      badgeSize: BADGE,
      toolbarRect: narrowToolbar,
    });

    expect(narrowLayout.placement).toBe('bottom');
    expect(
      rectsOverlap(badgeRect(narrowLayout.left, narrowLayout.top), selectionBox(narrowSel), 0),
    ).toBe(false);
    expect(rectsOverlap(badgeRect(narrowLayout.left, narrowLayout.top), narrowToolbar, 0)).toBe(
      false,
    );
  });

  it('keeps dimension badge strictly outside above a bottom-touching selection', () => {
    const selection = { x: 300, y: 580, w: 500, h: 320 };
    const toolbar = computeAnnotationToolbarRect(
      selection.x + selection.w - 560,
      selection.y + selection.h + 10,
      VIEWPORT.width,
      VIEWPORT.height,
      false,
    );

    const layout = computeDimensionBadgeLayout({
      selection,
      viewport: VIEWPORT,
      badgeSize: BADGE,
      toolbarRect: toolbar,
    });

    expect(layout.placement).toBe('top');
    expect(layout.top + BADGE.height).toBeLessThanOrEqual(selection.y - 8);
    expect(rectsOverlap(badgeRect(layout.left, layout.top), selectionBox(selection), 0)).toBe(false);
  });

  it('falls back to outside side when selection spans full height with side space', () => {
    const selection = { x: 220, y: 0, w: 600, h: 900 };
    const layout = computeDimensionBadgeLayout({
      selection,
      viewport: VIEWPORT,
      badgeSize: BADGE,
      toolbarRect: null,
    });

    expect(layout.placement).toBe('right');
    expect(layout.left).toBe(selection.x + selection.w + 8);
    expect(rectsOverlap(badgeRect(layout.left, layout.top), selectionBox(selection), 0)).toBe(false);
  });

  it('uses translucent inside-corner fallback for near-fullscreen selections and dodges pointer', () => {
    const selection = { x: 0, y: 0, w: 1440, h: 900 };
    const restLayout = computeDimensionBadgeLayout({
      selection,
      viewport: VIEWPORT,
      badgeSize: BADGE,
      toolbarRect: null,
      cursor: { x: 700, y: 450 },
    });

    expect(restLayout.placement).toBe('inside-corner');
    expect(restLayout.translucent).toBe(true);
    expect(restLayout.faded).toBe(false);
    expect(restLayout.left).toBe(10);
    expect(restLayout.top).toBe(10);

    // Move cursor into top-left corner -> badge dodges away to top-right corner
    const dodgeLayout = computeDimensionBadgeLayout({
      selection,
      viewport: VIEWPORT,
      badgeSize: BADGE,
      toolbarRect: null,
      cursor: { x: 24, y: 18 },
    });

    expect(dodgeLayout.placement).toBe('inside-corner');
    expect(dodgeLayout.translucent).toBe(true);
    expect(dodgeLayout.left).toBeGreaterThan(VIEWPORT.width / 2);
  });
});
