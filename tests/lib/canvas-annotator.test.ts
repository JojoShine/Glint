import { describe, expect, it } from 'vitest';
import {
  Annotation,
  canRedo,
  canUndo,
  clampMosaicRect,
  createAnnotatorState,
  deleteAnnotation,
  fontSizeForStrokeWidth,
  getTextBoundingBox,
  hitTestAnnotation,
  hitTestAnnotations,
  moveAnnotation,
  nextStepNumber,
  previewMoveAnnotation,
  pushAnnotation,
  redo,
  renderAnnotations,
  strokeWidthForFontSize,
  undo,
  updateAnnotation,
} from '../../src/lib/canvas-annotator';

describe('canvas-annotator', () => {
  it('supports undo/redo stack, auto-increments step badges, and truncates redo on new stroke', () => {
    let s = createAnnotatorState();
    expect(nextStepNumber(s)).toBe(1);

    s = pushAnnotation(s, {
      kind: 'step',
      x: 10,
      y: 20,
      number: nextStepNumber(s),
      color: '#FF3B30',
    });
    expect(nextStepNumber(s)).toBe(2);

    s = pushAnnotation(s, {
      kind: 'rect',
      x: 0,
      y: 0,
      w: 50,
      h: 40,
      color: '#007AFF',
      strokeWidth: 2,
    });
    expect(s.items).toHaveLength(2);

    s = undo(s);
    expect(s.items).toHaveLength(1);
    expect(s.redoStack).toHaveLength(1);

    s = redo(s);
    expect(s.items).toHaveLength(2);
    expect(s.redoStack).toHaveLength(0);

    // Undo and push a new item -> redo stack must truncate
    s = undo(s);
    s = pushAnnotation(s, {
      kind: 'step',
      x: 30,
      y: 40,
      number: nextStepNumber(s),
      color: '#FF3B30',
    });
    expect(s.redoStack).toHaveLength(0);
    expect(nextStepNumber(s)).toBe(3);
  });

  it('clamps negative or out-of-bounds mosaic regions safely to image bounds', () => {
    expect(clampMosaicRect(-10, 50, 40, 80, 100, 100)).toEqual({
      x: 0,
      y: 50,
      w: 30,
      h: 50,
    });
    expect(clampMosaicRect(80, 80, -30, -20, 100, 100)).toEqual({
      x: 50,
      y: 60,
      w: 30,
      h: 20,
    });
  });

  it('maps stroke widths to synced text font sizes and renders multiline HiDPI text with crop offset', () => {
    expect(fontSizeForStrokeWidth(2)).toBe(14);
    expect(fontSizeForStrokeWidth(4)).toBe(18);
    expect(fontSizeForStrokeWidth(7)).toBe(24);

    const calls: Array<{ text: string; x: number; y: number; fillStyle: string }> = [];
    const backgrounds: string[] = [];
    let currentFillStyle = '';
    const mockCtx = {
      save() {},
      restore() {},
      font: '',
      textBaseline: 'alphabetic',
      beginPath() {},
      moveTo() {},
      arcTo() {},
      closePath() {},
      fill() {
        expect(calls).toHaveLength(0);
        backgrounds.push(currentFillStyle);
      },
      set fillStyle(val: string) {
        currentFillStyle = val;
      },
      get fillStyle() {
        return currentFillStyle;
      },
      measureText(text: string) {
        // 10px per character in mock metrics
        return { width: Array.from(text).length * 10 };
      },
      fillText(text: string, x: number, y: number) {
        calls.push({ text, x, y, fillStyle: currentFillStyle });
      },
    } as unknown as CanvasRenderingContext2D;

    renderAnnotations(
      mockCtx,
      [
        {
          kind: 'text',
          x: 120,
          y: 90,
          text: '第一行\n第二行测试',
          color: '#007AFF',
          fontSize: 18,
          maxWidth: 16, // 16 * scale(2) = 32px -> wraps every 3 chars (30px <= 32px)
        },
      ],
      2,
      100,
      50,
    );

    expect(backgrounds).toHaveLength(1);
    expect(backgrounds[0]).not.toBe('#007AFF');
    const fgCalls = calls.filter((c) => c.fillStyle === '#007AFF');
    expect(fgCalls.map((c) => c.text)).toEqual(['第一行', '第二行', '测试']);
    // drawX = (120 - 100) * 2 = 40
    expect(fgCalls[0].x).toBe(40);
    // Subsequent lines advance strictly downward by scaled lineHeight
    expect(fgCalls[1].y).toBeGreaterThan(fgCalls[0].y);
    expect(fgCalls[2].y).toBeGreaterThan(fgCalls[1].y);
  });

  it('hit-tests rectangle ONLY on its 4 border edges and keeps hollow interior free', () => {
    const rect: Annotation = {
      kind: 'rect',
      x: 100,
      y: 80,
      w: 220,
      h: 160,
      color: '#FF3B30',
      strokeWidth: 4,
      radius: 6,
    };

    // Hits all 4 borders (exact and within ±7px tolerance)
    expect(hitTestAnnotation(rect, 210, 80)).toBe(true); // top edge
    expect(hitTestAnnotation(rect, 210, 85)).toBe(true); // 5px inside top edge
    expect(hitTestAnnotation(rect, 210, 74)).toBe(true); // 6px outside top edge
    expect(hitTestAnnotation(rect, 210, 240)).toBe(true); // bottom edge
    expect(hitTestAnnotation(rect, 100, 160)).toBe(true); // left edge
    expect(hitTestAnnotation(rect, 320, 160)).toBe(true); // right edge

    // Hollow interior MUST NOT be hit so users can draw arrows / text inside
    expect(hitTestAnnotation(rect, 210, 160)).toBe(false); // center
    expect(hitTestAnnotation(rect, 120, 100)).toBe(false); // 20px inside top-left
    expect(hitTestAnnotation(rect, 300, 220)).toBe(false); // 20px inside bottom-right

    // Outside beyond tolerance MUST NOT be hit
    expect(hitTestAnnotation(rect, 80, 160)).toBe(false);
    expect(hitTestAnnotation(rect, 210, 60)).toBe(false);

    // Negative width/height rect (drawn bottom-right to top-left) also works accurately
    const reversedRect: Annotation = {
      kind: 'rect',
      x: 320,
      y: 240,
      w: -220,
      h: -160,
      color: '#007AFF',
      strokeWidth: 4,
    };
    expect(hitTestAnnotation(reversedRect, 100, 160)).toBe(true); // left edge
    expect(hitTestAnnotation(reversedRect, 210, 160)).toBe(false); // hollow center
  });

  it('hit-tests arrow shaft segment and arrowhead within tolerance', () => {
    const arrow: Annotation = {
      kind: 'arrow',
      x1: 50,
      y1: 50,
      x2: 250,
      y2: 150,
      color: '#FF3B30',
      strokeWidth: 4,
    };

    // Midpoint on shaft
    expect(hitTestAnnotation(arrow, 150, 100)).toBe(true);
    // Point 6px perpendicular from shaft midpoint (within <= 8px tolerance)
    expect(hitTestAnnotation(arrow, 150, 106)).toBe(true);
    // Arrowhead tip and wing area
    expect(hitTestAnnotation(arrow, 250, 150)).toBe(true);
    expect(hitTestAnnotation(arrow, 240, 138)).toBe(true);

    // Far away from shaft and beyond endpoints
    expect(hitTestAnnotation(arrow, 150, 130)).toBe(false);
    expect(hitTestAnnotation(arrow, 20, 35)).toBe(false);
    expect(hitTestAnnotation(arrow, 280, 165)).toBe(false);
  });

  it('hit-tests multiline wrapped text using Canvas-consistent bounding box and supports step circles', () => {
    const fixedMeasure = (text: string) => Array.from(text).length * 10;
    const textItem: Extract<Annotation, { kind: 'text' }> = {
      kind: 'text',
      x: 120,
      y: 90,
      text: '第一行\n第二行测试',
      color: '#007AFF',
      fontSize: 18,
      maxWidth: 35, // wraps every 3 chars -> 3 lines of width 30px
    };

    const box = getTextBoundingBox(textItem, fixedMeasure);
    expect(box.x).toBe(120);
    expect(box.y).toBe(90);
    expect(box.w).toBe(30); // max line is 3 chars * 10px
    expect(box.h).toBe(3 * Math.round(18 * 1.35)); // 3 lines * 24px = 72px

    // Inside top line, bottom wrapped line, and padding
    expect(hitTestAnnotation(textItem, 130, 100, { measureText: fixedMeasure })).toBe(true);
    expect(hitTestAnnotation(textItem, 135, 155, { measureText: fixedMeasure })).toBe(true);
    expect(hitTestAnnotation(textItem, 116, 86, { measureText: fixedMeasure })).toBe(true); // within 6px pad

    // Outside box + padding
    expect(hitTestAnnotation(textItem, 170, 110, { measureText: fixedMeasure })).toBe(false);
    expect(hitTestAnnotation(textItem, 130, 180, { measureText: fixedMeasure })).toBe(false);

    // Step circular badge hit-test
    const step: Annotation = { kind: 'step', x: 300, y: 200, number: 1, color: '#FF3B30' };
    expect(hitTestAnnotation(step, 300, 200)).toBe(true);
    expect(hitTestAnnotation(step, 312, 205)).toBe(true);
    expect(hitTestAnnotation(step, 330, 200)).toBe(false);

    // Brush and mosaic are not movable hit targets
    expect(
      hitTestAnnotation(
        { kind: 'mosaic', x: 10, y: 10, w: 50, h: 50, blockSize: 12 },
        25,
        25,
      ),
    ).toBe(false);
  });

  it('prefers top-most annotation in hitTestAnnotations when elements overlap', () => {
    const fixedMeasure = (text: string) => Array.from(text).length * 10;
    const items: Annotation[] = [
      { kind: 'rect', x: 100, y: 100, w: 200, h: 150, color: '#FF3B30', strokeWidth: 4 },
      { kind: 'arrow', x1: 100, y1: 100, x2: 220, y2: 180, color: '#007AFF', strokeWidth: 4 },
      { kind: 'text', x: 180, y: 150, text: '置顶文字', color: '#1D1D1F', fontSize: 18 },
    ];

    // At (100, 100) both rect top-left corner and arrow start overlap -> arrow (index 1) wins
    expect(hitTestAnnotations(items, 100, 100, { measureText: fixedMeasure })).toBe(1);
    // At (200, 165) arrow passes right through text box -> top-most text (index 2) wins
    expect(hitTestAnnotations(items, 200, 165, { measureText: fixedMeasure })).toBe(2);
    // On rect bottom edge (200, 250) where only rect exists -> rect (index 0) wins
    expect(hitTestAnnotations(items, 200, 250, { measureText: fixedMeasure })).toBe(0);
    // Inside rect hollow interior away from arrow & text -> no hit (-1)
    expect(hitTestAnnotations(items, 270, 130, { measureText: fixedMeasure })).toBe(-1);
  });

  it('translates rect, arrow, and text with single atomic undo/redo and skips zero displacement', () => {
    let state = createAnnotatorState();
    state = pushAnnotation(state, {
      kind: 'rect',
      x: 50,
      y: 60,
      w: 120,
      h: 80,
      color: '#FF3B30',
      strokeWidth: 4,
    });
    state = pushAnnotation(state, {
      kind: 'arrow',
      x1: 10,
      y1: 20,
      x2: 90,
      y2: 70,
      color: '#007AFF',
      strokeWidth: 4,
    });
    state = pushAnnotation(state, {
      kind: 'text',
      x: 200,
      y: 120,
      text: '说明文字',
      color: '#1D1D1F',
      fontSize: 18,
    });

    // Live drag preview does not mutate state
    const preview = previewMoveAnnotation(state.items, 0, 35, -15);
    expect(preview[0]).toMatchObject({ kind: 'rect', x: 85, y: 45 });
    expect(state.items[0]).toMatchObject({ kind: 'rect', x: 50, y: 60 });

    const historyLenBeforeNoop = state.history.length;
    // Zero displacement MUST NOT push onto history or alter state reference
    const afterNoop = moveAnnotation(state, 0, 0, 0);
    expect(afterNoop).toBe(state);
    expect(afterNoop.history).toHaveLength(historyLenBeforeNoop);

    // Move rect -> single atomic history step
    const movedRect = moveAnnotation(state, 0, 35, -15);
    expect(movedRect.items[0]).toMatchObject({ kind: 'rect', x: 85, y: 45, w: 120, h: 80 });
    expect(movedRect.history).toHaveLength(historyLenBeforeNoop + 1);

    // Move arrow -> both endpoints translate together
    const movedArrow = moveAnnotation(movedRect, 1, -10, 25);
    expect(movedArrow.items[1]).toMatchObject({ kind: 'arrow', x1: 0, y1: 45, x2: 80, y2: 95 });

    // Move text -> x/y translate together
    const movedText = moveAnnotation(movedArrow, 2, 40, 30);
    expect(movedText.items[2]).toMatchObject({ kind: 'text', x: 240, y: 150, text: '说明文字' });

    // Single undo reverts text move in one press
    const undoText = undo(movedText);
    expect(undoText.items[2]).toMatchObject({ kind: 'text', x: 200, y: 120 });
    expect(undoText.items[1]).toMatchObject({ kind: 'arrow', x1: 0, y1: 45, x2: 80, y2: 95 });
    expect(canRedo(undoText)).toBe(true);

    // Zero displacement while redoStack is non-empty MUST NOT clear redoStack
    const noopWithRedo = moveAnnotation(undoText, 2, 0, 0);
    expect(noopWithRedo).toBe(undoText);
    expect(canRedo(noopWithRedo)).toBe(true);

    // Redo restores text move cleanly
    const redoneText = redo(undoText);
    expect(redoneText.items[2]).toMatchObject({ kind: 'text', x: 240, y: 150 });

    // Two more undos revert arrow and rect moves back to exact origins
    const undoAllMoves = undo(undo(undo(redoneText)));
    expect(undoAllMoves.items[0]).toMatchObject({ kind: 'rect', x: 50, y: 60 });
    expect(undoAllMoves.items[1]).toMatchObject({ kind: 'arrow', x1: 10, y1: 20, x2: 90, y2: 70 });
    expect(undoAllMoves.items[2]).toMatchObject({ kind: 'text', x: 200, y: 120 });
  });

  it('deletes and updates annotations atomically with full undo/redo support', () => {
    let state = createAnnotatorState();
    state = pushAnnotation(state, {
      kind: 'rect',
      x: 10,
      y: 20,
      w: 100,
      h: 50,
      color: '#FF3B30',
      strokeWidth: 4,
    });
    expect(strokeWidthForFontSize(14)).toBe(2);
    expect(strokeWidthForFontSize(18)).toBe(4);
    expect(strokeWidthForFontSize(24)).toBe(7);

    // Deleting the sole item leaves items empty, yet canUndo remains true
    const deleted = deleteAnnotation(state, 0);
    expect(deleted.items).toHaveLength(0);
    expect(canUndo(deleted)).toBe(true);

    // Undo restores the deleted item
    const restored = undo(deleted);
    expect(restored.items).toHaveLength(1);
    expect(restored.items[0]).toMatchObject({ kind: 'rect', x: 10, y: 20 });

    // Redo deletes it again
    const redeleted = redo(restored);
    expect(redeleted.items).toHaveLength(0);

    // No-op update does not pollute undo history
    const unchanged = updateAnnotation(restored, 0, { ...restored.items[0] });
    expect(unchanged).toBe(restored);
  });
});
