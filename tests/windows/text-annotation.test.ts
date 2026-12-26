import { describe, expect, it } from 'vitest';
import {
  createAnnotatorState,
  fontSizeForStrokeWidth,
  redo,
  undo,
} from '../../src/lib/canvas-annotator';
import {
  commitPendingText,
  createEditTextSession,
  createPendingTextSession,
  IME_COMPOSITION_END_GUARD_MS,
  reclampPendingTextSession,
  resolveOverlayKeyAction,
  resolveTextEditorKeyAction,
  TEXT_DISMISS_GUARD_MS,
  TEXT_EDITOR_INSET_X,
  TEXT_EDITOR_INSET_Y,
} from '../../src/windows/overlay/text-annotation';

describe('overlay text-annotation state machine & keyboard isolation', () => {
  const selection = { x: 100, y: 80, w: 400, h: 300 };

  it('commits text on Enter without closing or confirming the screenshot overlay', () => {
    const pending = createPendingTextSession(1, 180, 160, selection, 18);
    expect(pending).not.toBeNull();
    const editing = { ...pending!, value: '关键标注' };

    // Pressing Enter inside the text editor requests commit (not overlay confirm)
    const editorAction = resolveTextEditorKeyAction(
      { key: 'Enter', isComposing: false, keyCode: 13 },
      { isComposing: false, lastCompositionEndAt: 0, now: 1000 },
    );
    expect(editorAction).toBe('commit');

    // Commit pushes text annotation with synced color & font size
    const { annotator, committed } = commitPendingText(
      createAnnotatorState(),
      editing,
      '#007AFF',
      7,
    );
    expect(committed).toBe(true);
    expect(annotator.items).toHaveLength(1);
    expect(annotator.items[0]).toMatchObject({
      kind: 'text',
      x: editing.x,
      y: editing.y,
      text: '关键标注',
      color: '#007AFF',
      fontSize: fontSizeForStrokeWidth(7),
    });

    // Even if the same Enter event reaches window (e.g. bubbling from TEXTAREA),
    // or a buffered/repeat Enter arrives right after commit, overlay MUST NOT exit.
    expect(
      resolveOverlayKeyAction(
        { key: 'Enter', targetTagName: 'TEXTAREA' },
        {
          hasPendingText: false,
          hasSelection: true,
          isDraggingSelect: false,
          isErrorMode: false,
          isLongshotMode: false,
          isComposing: false,
          lastCompositionEndAt: 0,
          lastTextDismissAt: 1000,
          now: 1000,
        },
      ),
    ).toBe('ignore');

    expect(
      resolveOverlayKeyAction(
        { key: 'Enter', targetTagName: 'BODY' },
        {
          hasPendingText: false,
          hasSelection: true,
          isDraggingSelect: false,
          isErrorMode: false,
          isLongshotMode: false,
          isComposing: false,
          lastCompositionEndAt: 0,
          lastTextDismissAt: 1000,
          now: 1000 + TEXT_DISMISS_GUARD_MS - 10,
        },
      ),
    ).toBe('ignore');

    // Only a deliberate Enter AFTER the guard window (with no open text box) confirms overlay
    expect(
      resolveOverlayKeyAction(
        { key: 'Enter', targetTagName: 'BODY' },
        {
          hasPendingText: false,
          hasSelection: true,
          isDraggingSelect: false,
          isErrorMode: false,
          isLongshotMode: false,
          isComposing: false,
          lastCompositionEndAt: 0,
          lastTextDismissAt: 1000,
          now: 1000 + TEXT_DISMISS_GUARD_MS + 50,
        },
      ),
    ).toBe('confirm-overlay');
  });

  it('ignores Enter and Escape during Chinese IME composition including macOS WKWebView compositionend quirk', () => {
    // 1. Active isComposing flag
    expect(
      resolveTextEditorKeyAction(
        { key: 'Enter', isComposing: true, keyCode: 13 },
        { isComposing: true, lastCompositionEndAt: 0, now: 2000 },
      ),
    ).toBe('ime-ignore');

    // 2. Legacy IME keyCode === 229
    expect(
      resolveTextEditorKeyAction(
        { key: 'Enter', isComposing: false, keyCode: 229 },
        { isComposing: false, lastCompositionEndAt: 0, now: 2000 },
      ),
    ).toBe('ime-ignore');

    // 3. Process key
    expect(
      resolveTextEditorKeyAction(
        { key: 'Process', isComposing: false },
        { isComposing: false, lastCompositionEndAt: 0, now: 2000 },
      ),
    ).toBe('ime-ignore');

    // 4. macOS WKWebView quirk: compositionend fires 5ms BEFORE Enter keydown
    expect(
      resolveTextEditorKeyAction(
        { key: 'Enter', isComposing: false, keyCode: 13 },
        {
          isComposing: false,
          lastCompositionEndAt: 2000,
          now: 2000 + IME_COMPOSITION_END_GUARD_MS - 10,
        },
      ),
    ).toBe('ime-ignore');

    // 5. Escape during IME only cancels IME candidate bar, NOT the text box
    expect(
      resolveTextEditorKeyAction(
        { key: 'Escape', isComposing: true },
        { isComposing: true, lastCompositionEndAt: 0, now: 2000 },
      ),
    ).toBe('ime-ignore');

    // 6. After composition ends and guard passes, Enter commits cleanly
    expect(
      resolveTextEditorKeyAction(
        { key: 'Enter', isComposing: false, keyCode: 13 },
        {
          isComposing: false,
          lastCompositionEndAt: 2000,
          now: 2000 + IME_COMPOSITION_END_GUARD_MS + 100,
        },
      ),
    ).toBe('commit');
  });

  it('cancels only text editing on first Escape and exits overlay only on second Escape', () => {
    // First Esc inside text editor cancels editing only
    expect(
      resolveTextEditorKeyAction(
        { key: 'Escape' },
        { isComposing: false, lastCompositionEndAt: 0, now: 3000 },
      ),
    ).toBe('cancel');

    // Even if focus escaped textarea while pendingText is open, Esc cancels ONLY text
    expect(
      resolveOverlayKeyAction(
        { key: 'Escape', targetTagName: 'BODY' },
        {
          hasPendingText: true,
          hasSelection: true,
          isDraggingSelect: false,
          isErrorMode: false,
          isLongshotMode: false,
          isComposing: false,
          lastCompositionEndAt: 0,
          lastTextDismissAt: 0,
          now: 3000,
        },
      ),
    ).toBe('cancel-text');

    // Second Esc after editor closed & cooldown elapsed exits overlay
    expect(
      resolveOverlayKeyAction(
        { key: 'Escape', targetTagName: 'BODY' },
        {
          hasPendingText: false,
          hasSelection: true,
          isDraggingSelect: false,
          isErrorMode: false,
          isLongshotMode: false,
          isComposing: false,
          lastCompositionEndAt: 0,
          lastTextDismissAt: 3000,
          now: 3000 + TEXT_DISMISS_GUARD_MS + 20,
        },
      ),
    ).toBe('close-overlay');
  });

  it('supports Shift+Enter newlines, discards empty text, and supports undo/redo after commit', () => {
    expect(
      resolveTextEditorKeyAction(
        { key: 'Enter', shiftKey: true },
        { isComposing: false, lastCompositionEndAt: 0, now: 4000 },
      ),
    ).toBe('newline');

    const pending = createPendingTextSession(2, 150, 150, selection, 18)!;

    // Blank / whitespace-only text must be discarded with zero side effects
    const blankRes = commitPendingText(
      createAnnotatorState(),
      { ...pending, value: '   \n\t  ' },
      '#FF3B30',
      4,
    );
    expect(blankRes.committed).toBe(false);
    expect(blankRes.annotator.items).toHaveLength(0);

    // Multiline text commits cleanly and supports Cmd+Z undo & Shift+Cmd+Z redo
    const multilineRes = commitPendingText(
      blankRes.annotator,
      { ...pending, value: '第一行\r\n第二行' },
      '#FF3B30',
      4,
    );
    expect(multilineRes.committed).toBe(true);
    expect(multilineRes.annotator.items).toHaveLength(1);
    expect(multilineRes.annotator.items[0]).toMatchObject({
      kind: 'text',
      text: '第一行\n第二行',
      fontSize: 18,
    });

    // Global Cmd+Z / Shift+Cmd+Z resolve to undo / redo after text editor closes
    expect(
      resolveOverlayKeyAction(
        { key: 'z', metaKey: true, targetTagName: 'BODY' },
        {
          hasPendingText: false,
          hasSelection: true,
          isDraggingSelect: false,
          isErrorMode: false,
          isLongshotMode: false,
          isComposing: false,
          lastCompositionEndAt: 0,
          lastTextDismissAt: 0,
          now: 5000,
        },
      ),
    ).toBe('undo');

    const undone = undo(multilineRes.annotator);
    expect(undone.items).toHaveLength(0);
    expect(undone.redoStack).toHaveLength(1);

    expect(
      resolveOverlayKeyAction(
        { key: 'z', metaKey: true, shiftKey: true, targetTagName: 'BODY' },
        {
          hasPendingText: false,
          hasSelection: true,
          isDraggingSelect: false,
          isErrorMode: false,
          isLongshotMode: false,
          isComposing: false,
          lastCompositionEndAt: 0,
          lastTextDismissAt: 0,
          now: 5100,
        },
      ),
    ).toBe('redo');

    const redone = redo(undone);
    expect(redone.items).toHaveLength(1);
    expect(redone.items[0]).toMatchObject({ kind: 'text', text: '第一行\n第二行' });
  });

  it('clamps text editor placement strictly within selection bounds and rejects outside clicks', () => {
    // Outside selection -> null
    expect(createPendingTextSession(1, 50, 50, selection, 18)).toBeNull();
    expect(createPendingTextSession(1, 600, 200, selection, 18)).toBeNull();

    // Near bottom-right corner -> clamped so editor never overflows selection
    const nearEdge = createPendingTextSession(2, 495, 375, selection, 18);
    expect(nearEdge).not.toBeNull();
    expect(nearEdge!.boxX).toBeGreaterThanOrEqual(selection.x);
    expect(nearEdge!.boxY).toBeGreaterThanOrEqual(selection.y);
    expect(nearEdge!.boxX + nearEdge!.maxWidth).toBeLessThanOrEqual(selection.x + selection.w);
    expect(nearEdge!.boxY + nearEdge!.maxHeight).toBeLessThanOrEqual(selection.y + selection.h);
    expect(nearEdge!.x).toBe(nearEdge!.boxX + TEXT_EDITOR_INSET_X);
    expect(nearEdge!.y).toBe(nearEdge!.boxY + TEXT_EDITOR_INSET_Y);

    // Growing font size reclamps cleanly within selection
    const reclamped = reclampPendingTextSession(nearEdge!, selection, 24);
    expect(reclamped.boxY + reclamped.maxHeight).toBeLessThanOrEqual(selection.y + selection.h);
    expect(reclamped.y).toBe(reclamped.boxY + TEXT_EDITOR_INSET_Y);
  });

  it('prevents focused buttons, longshot mode, and error mode from accidentally triggering overlay confirm on Enter', () => {
    const baseCtx = {
      hasPendingText: false,
      hasSelection: true,
      isDraggingSelect: false,
      isErrorMode: false,
      isLongshotMode: false,
      isComposing: false,
      lastCompositionEndAt: 0,
      lastTextDismissAt: 0,
      now: 6000,
    };

    expect(resolveOverlayKeyAction({ key: 'Enter', targetTagName: 'BUTTON' }, baseCtx)).toBe(
      'ignore',
    );
    expect(
      resolveOverlayKeyAction({ key: 'Enter', targetTagName: 'BODY' }, { ...baseCtx, isLongshotMode: true }),
    ).toBe('ignore');
    expect(
      resolveOverlayKeyAction({ key: 'Enter', targetTagName: 'BODY' }, { ...baseCtx, isErrorMode: true }),
    ).toBe('ignore');
    expect(
      resolveOverlayKeyAction({ key: 'Enter', repeat: true, targetTagName: 'BODY' }, baseCtx),
    ).toBe('ignore');
  });

  it('deletes selected annotation on Backspace/Delete only when not editing text', () => {
    const baseCtx = {
      hasPendingText: false,
      hasSelection: true,
      hasSelectedAnnotation: true,
      isDraggingSelect: false,
      isErrorMode: false,
      isLongshotMode: false,
      isComposing: false,
      lastCompositionEndAt: 0,
      lastTextDismissAt: 0,
      now: 7000,
    };

    expect(resolveOverlayKeyAction({ key: 'Backspace', targetTagName: 'BODY' }, baseCtx)).toBe(
      'delete-selected',
    );
    expect(resolveOverlayKeyAction({ key: 'Delete', targetTagName: 'BODY' }, baseCtx)).toBe(
      'delete-selected',
    );

    // Must NOT delete annotation when editing text or when no annotation is selected
    expect(
      resolveOverlayKeyAction(
        { key: 'Backspace', targetTagName: 'TEXTAREA' },
        { ...baseCtx, hasPendingText: true },
      ),
    ).toBe('ignore');
    expect(
      resolveOverlayKeyAction(
        { key: 'Delete', targetTagName: 'BODY' },
        { ...baseCtx, hasPendingText: true },
      ),
    ).toBe('ignore');
    expect(
      resolveOverlayKeyAction(
        { key: 'Backspace', targetTagName: 'BODY' },
        { ...baseCtx, hasSelectedAnnotation: false },
      ),
    ).toBe('ignore');
  });

  it('supports double-click re-editing of committed text with atomic undo and empty-text deletion', () => {
    const initial = commitPendingText(
      createAnnotatorState(),
      { ...createPendingTextSession(1, 180, 160, selection, 18)!, value: '初始文字' },
      '#FF3B30',
      4,
    ).annotator;

    const textItem = initial.items[0];
    expect(textItem.kind).toBe('text');
    if (textItem.kind !== 'text') return;

    // Re-open existing text for editing
    const editSession = createEditTextSession(2, 0, textItem, selection);
    expect(editSession.editingIndex).toBe(0);
    expect(editSession.value).toBe('初始文字');

    // Committing without changes is a no-op (does not push history)
    const unchanged = commitPendingText(initial, editSession, '#FF3B30', 4);
    expect(unchanged.committed).toBe(false);
    expect(unchanged.annotator).toBe(initial);

    // Committing modified text updates item in place with one atomic history entry
    const edited = commitPendingText(
      initial,
      { ...editSession, value: '修改后文字' },
      '#007AFF',
      7,
    );
    expect(edited.committed).toBe(true);
    expect(edited.annotator.items).toHaveLength(1);
    expect(edited.annotator.items[0]).toMatchObject({
      kind: 'text',
      text: '修改后文字',
      color: '#007AFF',
      fontSize: 24,
    });
    expect(undo(edited.annotator).items[0]).toMatchObject({
      kind: 'text',
      text: '初始文字',
      color: '#FF3B30',
      fontSize: 18,
    });

    // Clearing text while re-editing deletes that annotation cleanly
    const cleared = commitPendingText(edited.annotator, { ...editSession, value: '   ' }, '#007AFF', 7);
    expect(cleared.committed).toBe(true);
    expect(cleared.annotator.items).toHaveLength(0);
  });
});
