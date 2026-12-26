import {
  Annotation,
  AnnotatorState,
  deleteAnnotation,
  fontSizeForStrokeWidth,
  pushAnnotation,
  TEXT_LINE_HEIGHT_RATIO,
  TEXT_PAD_X,
  TEXT_PAD_Y,
  updateAnnotation,
} from '../../lib/canvas-annotator';
import { SelectionRect } from '../../lib/window-snap';

export const TEXT_EDITOR_PAD_X = TEXT_PAD_X;
export const TEXT_EDITOR_PAD_Y = TEXT_PAD_Y;
export const TEXT_EDITOR_BORDER = 1.5;
export const TEXT_EDITOR_INSET_X = TEXT_EDITOR_PAD_X + TEXT_EDITOR_BORDER;
export const TEXT_EDITOR_INSET_Y = TEXT_EDITOR_PAD_Y + TEXT_EDITOR_BORDER;

/**
 * Guard window (ms) after `compositionend` to handle macOS WKWebView's quirk
 * where `compositionend` fires immediately before the IME-confirm `Enter`
 * keydown event (causing `e.isComposing` to already be false).
 */
export const IME_COMPOSITION_END_GUARD_MS = 50;

/**
 * Cooldown (ms) after confirming or cancelling inline text so a duplicate,
 * buffered, or repeat Enter/Escape keydown cannot spill over and close the
 * screenshot overlay.
 */
export const TEXT_DISMISS_GUARD_MS = 150;

export interface PendingTextSession {
  id: number;
  /** Logical X of the text glyph origin (matches Canvas drawX). */
  x: number;
  /** Logical Y of the text block top (matches Canvas baseDrawY). */
  y: number;
  /** Logical X of the editor outer border box. */
  boxX: number;
  /** Logical Y of the editor outer border box. */
  boxY: number;
  /** Maximum outer box width before hitting the selection right edge. */
  maxWidth: number;
  /** Maximum outer box height before hitting the selection bottom edge. */
  maxHeight: number;
  value: string;
  /** Present when re-editing an existing committed text annotation by index. */
  editingIndex?: number;
}

export interface KeyEventLike {
  key: string;
  keyCode?: number;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
  targetTagName?: string | null;
  targetIsContentEditable?: boolean;
}

export type TextEditorKeyAction = 'ime-ignore' | 'newline' | 'commit' | 'cancel' | 'typing';

export type OverlayKeyAction =
  | 'ignore'
  | 'commit-text'
  | 'cancel-text'
  | 'confirm-overlay'
  | 'close-overlay'
  | 'undo'
  | 'redo'
  | 'delete-selected'
  | 'copy-hex';

export function isImeComposingEvent(
  e: KeyEventLike,
  isComposingState: boolean,
  lastCompositionEndAt: number,
  now: number,
): boolean {
  if (isComposingState) return true;
  if (e.isComposing === true) return true;
  if (e.nativeEvent?.isComposing === true) return true;
  if (e.keyCode === 229 || e.nativeEvent?.keyCode === 229) return true;
  if (e.key === 'Process') return true;
  if (
    e.key === 'Enter' &&
    lastCompositionEndAt > 0 &&
    now - lastCompositionEndAt >= 0 &&
    now - lastCompositionEndAt < IME_COMPOSITION_END_GUARD_MS
  ) {
    return true;
  }
  return false;
}

export function isEditableEventTarget(e: KeyEventLike): boolean {
  if (e.targetIsContentEditable) return true;
  const tag = e.targetTagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function isPointInsideSelection(x: number, y: number, selection: SelectionRect): boolean {
  return (
    x >= selection.x &&
    x <= selection.x + selection.w &&
    y >= selection.y &&
    y <= selection.y + selection.h
  );
}

function clampBoxToSelection(
  rawBoxX: number,
  rawBoxY: number,
  selection: SelectionRect,
  fontSize: number,
): { boxX: number; boxY: number; maxWidth: number; maxHeight: number; x: number; y: number } {
  const lineHeight = Math.round(fontSize * TEXT_LINE_HEIGHT_RATIO);
  const minBoxW = Math.min(180, Math.max(48, selection.w));
  const minBoxH = Math.min(lineHeight + TEXT_EDITOR_INSET_Y * 2, Math.max(24, selection.h));

  const maxBoxX = Math.max(selection.x, selection.x + selection.w - minBoxW);
  const maxBoxY = Math.max(selection.y, selection.y + selection.h - minBoxH);

  const boxX = Math.max(selection.x, Math.min(maxBoxX, Math.round(rawBoxX)));
  const boxY = Math.max(selection.y, Math.min(maxBoxY, Math.round(rawBoxY)));

  const maxWidth = Math.max(48, Math.round(selection.x + selection.w - boxX));
  const maxHeight = Math.max(minBoxH, Math.round(selection.y + selection.h - boxY));

  return {
    boxX,
    boxY,
    maxWidth,
    maxHeight,
    x: boxX + TEXT_EDITOR_INSET_X,
    y: boxY + TEXT_EDITOR_INSET_Y,
  };
}

export function createPendingTextSession(
  id: number,
  clickX: number,
  clickY: number,
  selection: SelectionRect,
  fontSize: number,
): PendingTextSession | null {
  if (!isPointInsideSelection(clickX, clickY, selection)) {
    return null;
  }
  const lineHeight = Math.round(fontSize * TEXT_LINE_HEIGHT_RATIO);
  const rawBoxX = clickX - TEXT_EDITOR_INSET_X;
  const rawBoxY = clickY - lineHeight / 2 - TEXT_EDITOR_INSET_Y;
  const clamped = clampBoxToSelection(rawBoxX, rawBoxY, selection, fontSize);
  return {
    id,
    ...clamped,
    value: '',
  };
}

export function createEditTextSession(
  id: number,
  editingIndex: number,
  item: Extract<Annotation, { kind: 'text' }>,
  selection: SelectionRect,
): PendingTextSession {
  const rawBoxX = item.x - TEXT_EDITOR_INSET_X;
  const rawBoxY = item.y - TEXT_EDITOR_INSET_Y;
  const clamped = clampBoxToSelection(rawBoxX, rawBoxY, selection, item.fontSize);
  return {
    id,
    ...clamped,
    value: item.text,
    editingIndex,
  };
}

export function reclampPendingTextSession(
  session: PendingTextSession,
  selection: SelectionRect,
  fontSize: number,
): PendingTextSession {
  const clamped = clampBoxToSelection(session.boxX, session.boxY, selection, fontSize);
  return {
    ...session,
    ...clamped,
  };
}

export function commitPendingText(
  annotator: AnnotatorState,
  pending: PendingTextSession | null,
  color: string,
  strokeWidth: number,
): { annotator: AnnotatorState; committed: boolean } {
  if (!pending) {
    return { annotator, committed: false };
  }
  const normalized = pending.value.replace(/\r\n/g, '\n').trim();
  if (pending.editingIndex !== undefined) {
    if (normalized.length === 0) {
      return {
        annotator: deleteAnnotation(annotator, pending.editingIndex),
        committed: true,
      };
    }
    const existing = annotator.items[pending.editingIndex];
    const nextItem: Extract<Annotation, { kind: 'text' }> = {
      kind: 'text',
      x: pending.x,
      y: pending.y,
      text: normalized,
      color,
      fontSize: fontSizeForStrokeWidth(strokeWidth),
      maxWidth:
        existing && existing.kind === 'text' && existing.maxWidth
          ? Math.max(24, Math.min(existing.maxWidth, pending.maxWidth - TEXT_EDITOR_INSET_X * 2))
          : Math.max(24, pending.maxWidth - TEXT_EDITOR_INSET_X * 2),
    };
    const nextAnnotator = updateAnnotation(annotator, pending.editingIndex, nextItem);
    return {
      annotator: nextAnnotator,
      committed: nextAnnotator !== annotator,
    };
  }

  if (normalized.length === 0) {
    return { annotator, committed: false };
  }
  return {
    annotator: pushAnnotation(annotator, {
      kind: 'text',
      x: pending.x,
      y: pending.y,
      text: normalized,
      color,
      fontSize: fontSizeForStrokeWidth(strokeWidth),
      maxWidth: Math.max(24, pending.maxWidth - TEXT_EDITOR_INSET_X * 2),
    }),
    committed: true,
  };
}

export function resolveTextEditorKeyAction(
  e: KeyEventLike,
  opts: { isComposing: boolean; lastCompositionEndAt: number; now: number },
): TextEditorKeyAction {
  if (isImeComposingEvent(e, opts.isComposing, opts.lastCompositionEndAt, opts.now)) {
    return 'ime-ignore';
  }
  if (e.key === 'Escape') {
    return 'cancel';
  }
  if (e.key === 'Enter') {
    if (e.shiftKey) {
      return 'newline';
    }
    return 'commit';
  }
  return 'typing';
}

export function resolveOverlayKeyAction(
  e: KeyEventLike,
  ctx: {
    hasPendingText: boolean;
    hasSelection: boolean;
    hasSelectedAnnotation?: boolean;
    isDraggingSelect: boolean;
    isErrorMode: boolean;
    isLongshotMode: boolean;
    isComposing: boolean;
    lastCompositionEndAt: number;
    lastTextDismissAt: number;
    now: number;
  },
): OverlayKeyAction {
  if (e.defaultPrevented) {
    return 'ignore';
  }
  if (isImeComposingEvent(e, ctx.isComposing, ctx.lastCompositionEndAt, ctx.now)) {
    return 'ignore';
  }
  if (isEditableEventTarget(e)) {
    return 'ignore';
  }

  // If a text box is still open (e.g., focus briefly left the textarea),
  // Enter commits and Escape cancels ONLY the text box — never exits the overlay!
  if (ctx.hasPendingText) {
    if (e.key === 'Escape') {
      return 'cancel-text';
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.repeat) {
      return 'commit-text';
    }
    return 'ignore';
  }

  const withinDismissGuard =
    ctx.lastTextDismissAt > 0 &&
    ctx.now - ctx.lastTextDismissAt >= 0 &&
    ctx.now - ctx.lastTextDismissAt < TEXT_DISMISS_GUARD_MS;

  if (e.key === 'Escape') {
    if (e.repeat || withinDismissGuard) {
      return 'ignore';
    }
    return 'close-overlay';
  }

  if (e.key === 'Enter') {
    if (e.repeat || withinDismissGuard) {
      return 'ignore';
    }
    if (e.targetTagName?.toUpperCase() === 'BUTTON') {
      return 'ignore';
    }
    if (ctx.isErrorMode || ctx.isLongshotMode || !ctx.hasSelection || ctx.isDraggingSelect) {
      return 'ignore';
    }
    if (e.shiftKey || e.altKey) {
      return 'ignore';
    }
    return 'confirm-overlay';
  }

  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'z') {
    if (ctx.isErrorMode || ctx.isLongshotMode) {
      return 'ignore';
    }
    return e.shiftKey ? 'redo' : 'undo';
  }

  if (
    !e.metaKey &&
    !e.ctrlKey &&
    !e.altKey &&
    (e.key === 'Backspace' || e.key === 'Delete')
  ) {
    if (
      ctx.hasSelectedAnnotation &&
      !ctx.isErrorMode &&
      !ctx.isLongshotMode &&
      !ctx.isDraggingSelect
    ) {
      return 'delete-selected';
    }
    return 'ignore';
  }

  if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'c') {
    if (!ctx.hasSelection && !ctx.isErrorMode && !ctx.isLongshotMode) {
      return 'copy-hex';
    }
  }

  return 'ignore';
}
