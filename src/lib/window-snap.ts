export interface WindowRect {
  id: number;
  title: string;
  appName?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
}

export interface SelectionRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function findSnappedWindow(
  cursorX: number,
  cursorY: number,
  windows: readonly WindowRect[],
): WindowRect | null {
  let best: WindowRect | null = null;
  for (const win of windows) {
    if (win.width <= 0 || win.height <= 0) continue;
    const inside =
      cursorX >= win.x &&
      cursorX <= win.x + win.width &&
      cursorY >= win.y &&
      cursorY <= win.y + win.height;
    if (!inside) continue;
    if (!best || win.zIndex > best.zIndex) {
      best = win;
    }
  }
  return best;
}

export function clampSelectionToDisplay(
  rect: SelectionRect,
  displayW: number,
  displayH: number,
): SelectionRect {
  const maxW = Math.max(0, displayW);
  const maxH = Math.max(0, displayH);

  const rawX1 = Math.min(rect.x, rect.x + rect.w);
  const rawX2 = Math.max(rect.x, rect.x + rect.w);
  const rawY1 = Math.min(rect.y, rect.y + rect.h);
  const rawY2 = Math.max(rect.y, rect.y + rect.h);

  const x1 = Math.max(0, Math.min(maxW, rawX1));
  const x2 = Math.max(0, Math.min(maxW, rawX2));
  const y1 = Math.max(0, Math.min(maxH, rawY1));
  const y2 = Math.max(0, Math.min(maxH, rawY2));

  return {
    x: x1,
    y: y1,
    w: Math.max(0, x2 - x1),
    h: Math.max(0, y2 - y1),
  };
}

export const selectionHandles = ['nw', 'n', 'ne', 'w', 'e', 'sw', 's', 'se'] as const;
export type SelectionDrag = (typeof selectionHandles)[number] | 'move';

export function selectionHit(box: SelectionRect, x: number, y: number): SelectionDrag | null {
  const dx = x - box.x;
  const dy = y - box.y;
  const pad = Math.min(6, box.w / 3, box.h / 3);
  if (dx < -pad || dy < -pad || dx > box.w + pad || dy > box.h + pad) return null;
  const horizontal = dx <= pad ? 'w' : dx >= box.w - pad ? 'e' : '';
  const vertical = dy <= pad ? 'n' : dy >= box.h - pad ? 's' : '';
  return (`${vertical}${horizontal}` as SelectionDrag) || 'move';
}

export function adjustSelection(
  box: SelectionRect, handle: SelectionDrag, dx: number, dy: number, width: number, height: number,
): SelectionRect {
  if (handle === 'move') {
    return {
      ...box,
      x: Math.max(0, Math.min(width - box.w, box.x + dx)),
      y: Math.max(0, Math.min(height - box.h, box.y + dy)),
    };
  }
  // The capture toolbar needs both dimensions to be greater than 10 points.
  const right = box.x + box.w;
  const bottom = box.y + box.h;
  const x = handle.includes('w') ? Math.max(0, Math.min(right - 11, box.x + dx)) : box.x;
  const y = handle.includes('n') ? Math.max(0, Math.min(bottom - 11, box.y + dy)) : box.y;
  const endX = handle.includes('e') ? Math.min(width, Math.max(x + 11, right + dx)) : right;
  const endY = handle.includes('s') ? Math.min(height, Math.max(y + 11, bottom + dy)) : bottom;
  return { x, y, w: endX - x, h: endY - y };
}
