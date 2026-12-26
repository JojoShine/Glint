import { describe, expect, it } from 'vitest';
import { adjustSelection, clampSelectionToDisplay, findSnappedWindow, selectionHit } from '../../src/lib/window-snap';

describe('window-snap', () => {
  it('picks frontmost matching window by z-order and ignores non-matching windows', () => {
    const win = findSnappedWindow(150, 150, [
      { id: 1, title: 'Top', x: 100, y: 100, width: 200, height: 200, zIndex: 2 },
      { id: 2, title: 'Back', x: 0, y: 0, width: 500, height: 500, zIndex: 1 },
      { id: 3, title: 'Away', x: 600, y: 600, width: 200, height: 200, zIndex: 9 },
    ]);
    expect(win?.id).toBe(1);
    expect(findSnappedWindow(900, 900, [])).toBeNull();
  });

  it('normalizes negative drag rectangles and clamps safely to display bounds', () => {
    expect(clampSelectionToDisplay({ x: 200, y: 150, w: -250, h: -200 }, 1440, 900)).toEqual({
      x: 0,
      y: 0,
      w: 200,
      h: 150,
    });
    expect(clampSelectionToDisplay({ x: 1300, y: 800, w: 300, h: 200 }, 1440, 900)).toEqual({
      x: 1300,
      y: 800,
      w: 140,
      h: 100,
    });
  });
});

describe('selection adjustments', () => {
  const box = { x: 50, y: 60, w: 120, h: 80 };

  it.each([
    ['nw', 55, 67, 115, 73], ['n', 50, 67, 120, 73], ['ne', 50, 67, 125, 73],
    ['w', 55, 60, 115, 80], ['e', 50, 60, 125, 80],
    ['sw', 55, 60, 115, 87], ['s', 50, 60, 120, 87], ['se', 50, 60, 125, 87],
  ] as const)('keeps the opposite anchor fixed for %s', (handle, x, y, w, h) => {
    expect(adjustSelection(box, handle, 5, 7, 200, 200)).toEqual({ x, y, w, h });
  });

  it('moves without shrinking at display boundaries and preserves Retina steps', () => {
    expect(adjustSelection(box, 'move', 100, -80, 200, 200)).toEqual({ ...box, x: 80, y: 0 });
    expect(adjustSelection(box, 'move', 0.5, -0.5, 200, 200)).toEqual({ ...box, x: 50.5, y: 59.5 });
  });

  it('limits resizing without flipping or losing the selection', () => {
    expect(adjustSelection(box, 'nw', 300, 200, 200, 200)).toEqual({ x: 159, y: 129, w: 11, h: 11 });
    expect(adjustSelection(box, 'se', 500, 500, 200, 200)).toEqual({ ...box, w: 150, h: 140 });
  });

  it('distinguishes edges, corners, interior and new selections', () => {
    expect(selectionHit(box, 48, 61)).toBe('nw');
    expect(selectionHit(box, 169, 108)).toBe('e');
    expect(selectionHit(box, 116, 141)).toBe('s');
    expect(selectionHit(box, 109, 100)).toBe('move');
    expect(selectionHit(box, 20, 100)).toBeNull();
    expect(selectionHit({ ...box, w: 11, h: 11 }, 55, 65)).toBe('move');
  });
});
