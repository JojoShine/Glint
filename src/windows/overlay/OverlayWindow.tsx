import { applyCaptureAppearance, CaptureAppearance, DEFAULT_APPEARANCE } from '../../lib/capture-appearance';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Channel } from '@tauri-apps/api/core';
import { getCurrentWindow, LogicalPosition, LogicalSize } from '@tauri-apps/api/window';
import {
  ANNOTATION_TEXT_FONT,
  Annotation,
  AnnotationTool,
  AnnotatorState,
  canRedo,
  canUndo,
  createAnnotatorState,
  createCanvasTextMeasurer,
  deleteAnnotation,
  fontSizeForStrokeWidth,
  hitTestAnnotations,
  moveAnnotation,
  nextStepNumber,
  previewMoveAnnotation,
  pushAnnotation,
  redo,
  renderAnnotationHighlight,
  renderAnnotations,
  strokeWidthForFontSize,
  TEXT_LINE_HEIGHT_RATIO,
  textBackground,
  undo,
} from '../../lib/canvas-annotator';
import { formatBridgeError, invokeCommand, isTauriRuntime, isWindows } from '../../lib/tauri-bridge';
import {
  adjustSelection,
  clampSelectionToDisplay,
  selectionHandles,
  selectionHit,
  SelectionDrag,
  findSnappedWindow,
  SelectionRect,
  WindowRect,
} from '../../lib/window-snap';
import { AnnotationToolbar } from './AnnotationToolbar';
import {
  computeAnnotationToolbarRect,
  computeDimensionBadgeLayout,
  DEFAULT_DIMENSION_BADGE_SIZE,
  estimateDimensionBadgeWidth,
  RectBox,
} from './dimension-badge';
import { PixelLoupe } from './PixelLoupe';
import {
  commitPendingText,
  createEditTextSession,
  createPendingTextSession,
  PendingTextSession,
  reclampPendingTextSession,
  resolveOverlayKeyAction,
  resolveTextEditorKeyAction,
  TEXT_EDITOR_BORDER,
  TEXT_EDITOR_PAD_X,
  TEXT_EDITOR_PAD_Y,
} from './text-annotation';

interface LongshotStatus {
  frameCount: number;
  totalHeight: number;
  stopped: boolean;
  stoppedReason: string | null;
  needsOverlap: boolean;
}

interface DisplayInfo {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
  isPrimary?: boolean;
}

interface CaptureSessionPayload {
  captureAppearance: CaptureAppearance;
  includeWindowShadow: boolean;
  display: DisplayInfo;
  windows: WindowRect[];
  imagePngBase64: string;
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

export function OverlayWindow() {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const overlayMode = params.get('mode') ?? 'capture';
  const isRecordingPicker = overlayMode === 'record';
  const isRegionPicker = isRecordingPicker || overlayMode === 'longshot';
  const [starting, setStarting] = useState(false);
  const displayIdParam = params.get('displayId');
  const requestedDisplayId = displayIdParam ? Number(displayIdParam) : undefined;

  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [display, setDisplay] = useState<DisplayInfo>({
    id: 0,
    x: 0,
    y: 0,
    width: window.innerWidth,
    height: window.innerHeight,
    scaleFactor: window.devicePixelRatio || 1,
  });
  const [windows, setWindows] = useState<WindowRect[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [permissionUrl, setPermissionUrl] = useState<string | null>(null);

  const [selection, setSelection] = useState<SelectionRect | null>(null);
  const [isDraggingSelect, setIsDraggingSelect] = useState(false);
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const selectionDrag = useRef<{ box: SelectionRect; handle: SelectionDrag } | null>(null);
  const appearance = useRef(DEFAULT_APPEARANCE);
  const includeWindowShadow = useRef(true);
  const windowSelection = useRef<{ area: SelectionRect; id: number } | null>(null);
  const exporting = useRef(false);
  const snappedWindowRef = useRef<WindowRect | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [cursor, setCursor] = useState({ x: 0, y: 0 });
  const [pixelInfo, setPixelInfo] = useState({ hex: '#000000', rgb: 'RGB(0, 0, 0)' });
  const [copiedHex, setCopiedHex] = useState(false);

  const [tool, setTool] = useState<AnnotationTool>('select');
  const [color, setColor] = useState<string>('#FF3B30');
  const [strokeWidth, setStrokeWidth] = useState<number>(4);
  const [annotator, setAnnotator] = useState<AnnotatorState>(() => createAnnotatorState());
  const [draft, setDraft] = useState<Annotation | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [hoveredAnnotationIndex, setHoveredAnnotationIndex] = useState<number>(-1);
  const [dragAnnotation, setDragAnnotation] = useState<{
    index: number;
    startX: number;
    startY: number;
    dx: number;
    dy: number;
  } | null>(null);
  const dragAnnotationRef = useRef<{
    index: number;
    startX: number;
    startY: number;
    dx: number;
    dy: number;
  } | null>(null);
  const [pendingText, setPendingText] = useState<PendingTextSession | null>(null);
  const pendingTextRef = useRef<PendingTextSession | null>(null);
  const textInputRef = useRef<HTMLTextAreaElement | null>(null);
  const nextTextIdRef = useRef(1);
  const isComposingRef = useRef(false);
  const lastCompositionEndAtRef = useRef(0);
  const lastTextDismissAtRef = useRef(0);
  const [longshot, setLongshot] = useState<LongshotStatus | null>(null);
  const longshotActive = longshot !== null;
  const [finishing, setFinishing] = useState(false);

  const textFontSize = fontSizeForStrokeWidth(strokeWidth);
  const textLineHeight = Math.round(textFontSize * TEXT_LINE_HEIGHT_RATIO);

  const updatePendingText = useCallback((next: PendingTextSession | null) => {
    pendingTextRef.current = next;
    setPendingText(next);
  }, []);

  const commitCurrentPendingText = useCallback(
    (recordDismissGuard = true) => {
      const current = pendingTextRef.current;
      if (!current) return;
      isComposingRef.current = false;
      if (recordDismissGuard) {
        lastTextDismissAtRef.current = Date.now();
      }
      updatePendingText(null);
      setAnnotator((prev) => commitPendingText(prev, current, color, strokeWidth).annotator);
    },
    [color, strokeWidth, updatePendingText],
  );

  const cancelCurrentPendingText = useCallback(
    (recordDismissGuard = true) => {
      if (!pendingTextRef.current) return;
      isComposingRef.current = false;
      if (recordDismissGuard) {
        lastTextDismissAtRef.current = Date.now();
      }
      updatePendingText(null);
    },
    [updatePendingText],
  );

  // Reliably focus the overlay window and inline textarea whenever a new text session opens.
  useEffect(() => {
    if (!pendingText) return;
    if (isTauriRuntime()) {
      getCurrentWindow()
        .setFocus()
        .catch(() => {
          // ignore
        });
    }
    const focusTextarea = () => {
      const el = textInputRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      try {
        el.setSelectionRange(len, len);
      } catch {
        // ignore
      }
    };
    focusTextarea();
    const raf = window.requestAnimationFrame(focusTextarea);
    return () => window.cancelAnimationFrame(raf);
  }, [pendingText?.id]);

  // Keep active text editor clamped inside selection bounds if font size changes.
  useEffect(() => {
    if (!selection || !pendingTextRef.current) return;
    const reclamped = reclampPendingTextSession(pendingTextRef.current, selection, textFontSize);
    if (
      reclamped.boxX !== pendingTextRef.current.boxX ||
      reclamped.boxY !== pendingTextRef.current.boxY ||
      reclamped.maxWidth !== pendingTextRef.current.maxWidth ||
      reclamped.maxHeight !== pendingTextRef.current.maxHeight
    ) {
      updatePendingText(reclamped);
    }
  }, [selection, textFontSize, updatePendingText]);

  // Load frozen display snapshot on mount
  useEffect(() => {
    let cancelled = false;
    async function loadSession() {
      if (!isTauriRuntime()) return;
      try {
        const payload = await invokeCommand<CaptureSessionPayload>('start_capture_session', {
          displayId:
            typeof requestedDisplayId === 'number' && Number.isFinite(requestedDisplayId)
              ? requestedDisplayId
              : null,
        });
        if (cancelled) return;
        if (isRegionPicker && payload.display.id !== requestedDisplayId) {
          throw new Error('显示器已更改，请重新框选。');
        }
        appearance.current = payload.captureAppearance;
        includeWindowShadow.current = payload.includeWindowShadow;
        setDisplay(payload.display);
        // Convert global window coords into display-local logical coordinates
        const localWindows = payload.windows.map((w) => ({
          ...w,
          x: w.x - payload.display.x,
          y: w.y - payload.display.y,
        }));
        setWindows(localWindows);

        const img = new Image();
        img.onload = () => {
          const canvas = bgCanvasRef.current;
          if (!canvas) return;
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx?.drawImage(img, 0, 0);
        };
        img.src = `data:image/png;base64,${payload.imagePngBase64}`;
        if (isWindows) {
          await img.decode();
          if (cancelled) return;
          await getCurrentWindow().show();
          if (payload.display.isPrimary) await getCurrentWindow().setFocus();
        }
      } catch (err: unknown) {
        if (cancelled) return;
        if (isWindows) await getCurrentWindow().show();
        const parsed = err as { kind?: string; permission?: string; settingsUrl?: string } | string;
        if (typeof parsed === 'object' && parsed?.kind === 'permissionDenied') {
          setErrorMsg('Glint 需要「屏幕录制」权限才能截取屏幕内容。');
          setPermissionUrl(parsed.permission ?? 'screen_recording');
        } else {
          setErrorMsg(formatBridgeError(err));
        }
      }
    }
    loadSession();
    return () => {
      cancelled = true;
    };
  }, []);

  const hoveredWindow = useMemo(() => {
    if (selection) return null;
    return findSnappedWindow(cursor.x, cursor.y, windows);
  }, [cursor, selection, windows]);

  const measureOverlayText = useCallback(() => {
    const ctx = drawCanvasRef.current?.getContext('2d') ?? null;
    return createCanvasTextMeasurer(ctx);
  }, []);

  const finishAnnotationDrag = useCallback((): boolean => {
    const current = dragAnnotationRef.current;
    if (!current) return false;
    dragAnnotationRef.current = null;
    setDragAnnotation(null);
    if (Math.abs(current.dx) >= 0.5 || Math.abs(current.dy) >= 0.5) {
      setAnnotator((prev) => moveAnnotation(prev, current.index, current.dx, current.dy));
    }
    setSelectedIndex(current.index);
    return true;
  }, []);

  useEffect(() => {
    if (!dragAnnotation) return;
    const onWindowMouseUp = () => {
      finishAnnotationDrag();
    };
    window.addEventListener('mouseup', onWindowMouseUp);
    return () => window.removeEventListener('mouseup', onWindowMouseUp);
  }, [dragAnnotation, finishAnnotationDrag]);

  // Redraw live annotations overlay
  useEffect(() => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const scale = display.scaleFactor || 1;
    canvas.width = Math.round(window.innerWidth * scale);
    canvas.height = Math.round(window.innerHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const bg = bgCanvasRef.current;
    if (bg && selection && (annotator.items.some((i) => i.kind === 'mosaic') || draft?.kind === 'mosaic')) {
      ctx.drawImage(bg, 0, 0, canvas.width, canvas.height);
    }

    const previewItems = dragAnnotation
      ? previewMoveAnnotation(
          annotator.items,
          dragAnnotation.index,
          dragAnnotation.dx,
          dragAnnotation.dy,
        )
      : annotator.items;

    const editingIdx = pendingText?.editingIndex;
    const visibleItems =
      editingIdx !== undefined
        ? previewItems.filter((_, idx) => idx !== editingIdx)
        : previewItems;

    const items = draft ? [...visibleItems, draft] : visibleItems;
    renderAnnotations(ctx, items, scale);

    // Draw subtle Apple HIG hover/selection highlight on the live overlay only
    // (never included in exported PNG or clipboard image).
    if (!draft && !pendingText && !isDraggingSelect) {
      const measureText = createCanvasTextMeasurer(ctx);
      if (dragAnnotation && previewItems[dragAnnotation.index]) {
        renderAnnotationHighlight(
          ctx,
          previewItems[dragAnnotation.index],
          'dragging',
          scale,
          0,
          0,
          measureText,
        );
      } else {
        if (selectedIndex !== null && previewItems[selectedIndex]) {
          renderAnnotationHighlight(
            ctx,
            previewItems[selectedIndex],
            'selected',
            scale,
            0,
            0,
            measureText,
          );
        }
        if (
          hoveredAnnotationIndex !== -1 &&
          hoveredAnnotationIndex !== selectedIndex &&
          previewItems[hoveredAnnotationIndex]
        ) {
          renderAnnotationHighlight(
            ctx,
            previewItems[hoveredAnnotationIndex],
            'hover',
            scale,
            0,
            0,
            measureText,
          );
        }
      }
    }
  }, [
    annotator,
    draft,
    dragAnnotation,
    selectedIndex,
    hoveredAnnotationIndex,
    pendingText,
    isDraggingSelect,
    display.scaleFactor,
    selection,
  ]);

  const closeOverlay = useCallback(async () => {
    if (isTauriRuntime()) {
      if (longshotActive) {
        try {
          await invokeCommand('cancel_longshot');
        } catch {
          // ignore
        }
      }
      await invokeCommand('close_overlay_windows').catch(async () => {
        await getCurrentWindow().close();
      });
    }
  }, [longshotActive]);

  const cropSelection = useCallback((): HTMLCanvasElement | null => {
    if (!selection || selection.w < 2 || selection.h < 2) return null;
    const bg = bgCanvasRef.current;
    if (!bg || bg.width < 2 || bg.height < 2) return null;

    const logicalW = Math.max(1, window.innerWidth || display.width);
    const logicalH = Math.max(1, window.innerHeight || display.height);
    const scaleX = bg.width / logicalW;
    const scaleY = bg.height / logicalH;
    const scale = (scaleX + scaleY) / 2 || display.scaleFactor || 1;

    const clamped = clampSelectionToDisplay(selection, logicalW, logicalH);
    const sx = Math.max(0, Math.min(bg.width - 1, Math.round(clamped.x * scaleX)));
    const sy = Math.max(0, Math.min(bg.height - 1, Math.round(clamped.y * scaleY)));
    const sw = Math.max(1, Math.min(bg.width - sx, Math.round(clamped.w * scaleX)));
    const sh = Math.max(1, Math.min(bg.height - sy, Math.round(clamped.h * scaleY)));

    const out = document.createElement('canvas');
    out.width = sw;
    out.height = sh;
    const ctx = out.getContext('2d');
    if (!ctx) return null;

    ctx.drawImage(bg, sx, sy, sw, sh, 0, 0, sw, sh);
    const effectiveItems = pendingTextRef.current
      ? commitPendingText(annotator, pendingTextRef.current, color, strokeWidth).annotator.items
      : annotator.items;
    renderAnnotations(ctx, effectiveItems, scale, clamped.x, clamped.y);
    return out;
  }, [selection, display, annotator, color, strokeWidth]);

  const exportCapture = useCallback(async (save: boolean) => {
    if (exporting.current || !selection) return;
    exporting.current = true;
    try {
      const crop = cropSelection();
      if (!crop) return;
      const cfg = appearance.current;
      // Moving or resizing creates a new selection and drops the window treatment.
      const snapped = windowSelection.current?.area === selection ? windowSelection.current : null;
      const allowShadow = !snapped || includeWindowShadow.current;
      let mask: HTMLImageElement | undefined;
      if (snapped && cfg.enabled && cfg.rounded && !isWindows && isTauriRuntime()) {
        const shadow = cfg.shadow && allowShadow && cfg.opacity > 0;
        const png = await invokeCommand<string | null>('window_mask', {
          displayId: display.id, windowId: snapped.id, shadow,
          frame: { ...selection, x: selection.x + display.x, y: selection.y + display.y },
        }).catch(() => null);
        if (png) {
          const image = new Image();
          image.src = `data:image/png;base64,${png}`;
          await image.decode().catch(() => {});
          const pad = image.naturalWidth - crop.width;
          if (pad >= 0 && pad === image.naturalHeight - crop.height && pad % 2 === 0) mask = image;
        }
      }
      const output = applyCaptureAppearance(crop, cfg, allowShadow, mask);
      if (isTauriRuntime()) {
        const imagePngBase64 = output.toDataURL('image/png');
        if (save) await invokeCommand('save_captured_image', { imagePngBase64, prefix: 'glint' });
        else await invokeCommand('copy_image_to_clipboard', { imagePngBase64 });
      }
      await closeOverlay();
    } catch (e) {
      setActionError(formatBridgeError(e));
    } finally {
      exporting.current = false;
    }
  }, [cropSelection, selection, display, closeOverlay]);

  const handleDispatchMode = useCallback(
    async (target: 'ocr' | 'beautify' | 'pin') => {
      const dataUrl = cropSelection()?.toDataURL('image/png');
      if (!dataUrl || !selection) return;
      try {
        if (isTauriRuntime()) {
          await invokeCommand('finish_overlay_action', {
            action: target,
            imagePngBase64: dataUrl,
            width: Math.round(selection.w),
            height: Math.round(selection.h),
          });
        }
        await closeOverlay();
      } catch (e) {
        setActionError(formatBridgeError(e));
      }
    },
    [cropSelection, selection, closeOverlay],
  );

  const startRegion = useCallback(async (area = selection) => {
    if (!area || area.w <= 10 || area.h <= 10 || starting || !isTauriRuntime()) return;
    if (!display.id) return;
    const region = {
      displayId: display.id,
      selection: { ...area, x: display.x + area.x, y: display.y + area.y },
    };
    setActionError(null);
    setStarting(true);
    try {
      if (isRecordingPicker) {
        await invokeCommand('start_region_recording', region);
        return;
      }
      const progress = new Channel<LongshotStatus>();
      progress.onmessage = setLongshot;
      const initial = await invokeCommand<LongshotStatus>('start_longshot', { ...region, progress });
      setLongshot((previous) => previous ?? initial);
      const hudW = 460;
      const hudH = 60;
      const x = Math.max(12, Math.min(area.x, display.width - hudW - 12));
      const below = area.y + area.h + 12;
      const y = below + hudH <= display.height - 12 ? below : Math.max(12, area.y - hudH - 12);
      const win = getCurrentWindow();
      await win.setSize(new LogicalSize(hudW, hudH));
      await win.setPosition(new LogicalPosition(display.x + x, display.y + y));
    } catch (e) {
      setActionError(formatBridgeError(e));
    } finally {
      setStarting(false);
    }
  }, [selection, display, isRecordingPicker, starting]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = async (e: KeyboardEvent) => {
      if (starting || finishing) return;
      const target = e.target as HTMLElement | null;
      if (
        selection && !isDraggingSelect && !dragAnnotationRef.current && !draft &&
        !longshotActive && !pendingTextRef.current && !e.isComposing &&
        !target?.isContentEditable && !target?.matches('input, textarea, select') &&
        !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key.startsWith('Arrow')
      ) {
        e.preventDefault();
        const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
        const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp');
        const step = 1 / display.scaleFactor;
        setSelection((box) => box && adjustSelection(
          box, 'move', dx * step, dy * step, window.innerWidth, window.innerHeight,
        ));
        return;
      }
      const action = resolveOverlayKeyAction(
        {
          key: e.key,
          keyCode: e.keyCode,
          shiftKey: e.shiftKey,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          repeat: e.repeat,
          defaultPrevented: e.defaultPrevented,
          isComposing: e.isComposing,
          targetTagName: target?.tagName ?? null,
          targetIsContentEditable: Boolean(target?.isContentEditable),
        },
        {
          hasPendingText: pendingTextRef.current !== null,
          hasSelection: Boolean(selection && selection.w > 2 && selection.h > 2),
          hasSelectedAnnotation:
            selectedIndex !== null && selectedIndex >= 0 && selectedIndex < annotator.items.length,
          isDraggingSelect,
          isErrorMode: Boolean(errorMsg),
          isLongshotMode: longshotActive,
          isComposing: isComposingRef.current,
          lastCompositionEndAt: lastCompositionEndAtRef.current,
          lastTextDismissAt: lastTextDismissAtRef.current,
          now: Date.now(),
        },
      );

      switch (action) {
        case 'ignore':
          return;
        case 'commit-text':
          e.preventDefault();
          commitCurrentPendingText(true);
          return;
        case 'cancel-text':
          e.preventDefault();
          cancelCurrentPendingText(true);
          return;
        case 'close-overlay':
          e.preventDefault();
          await closeOverlay();
          return;
        case 'confirm-overlay':
          e.preventDefault();
          if (isRegionPicker) {
            await startRegion();
          } else if (overlayMode === 'ocr' || overlayMode === 'beautify') {
            await handleDispatchMode(overlayMode);
          } else {
            await exportCapture(false);
          }
          return;
        case 'undo':
          e.preventDefault();
          setSelectedIndex(null);
          setHoveredAnnotationIndex(-1);
          setAnnotator((prev) => undo(prev));
          return;
        case 'redo':
          e.preventDefault();
          setSelectedIndex(null);
          setHoveredAnnotationIndex(-1);
          setAnnotator((prev) => redo(prev));
          return;
        case 'delete-selected':
          e.preventDefault();
          if (selectedIndex !== null) {
            setAnnotator((prev) => deleteAnnotation(prev, selectedIndex));
            setSelectedIndex(null);
            setHoveredAnnotationIndex(-1);
          }
          return;
        case 'copy-hex':
          try {
            await navigator.clipboard.writeText(pixelInfo.hex);
            setCopiedHex(true);
            setTimeout(() => setCopiedHex(false), 1200);
          } catch {
            // ignore clipboard denial in headless tests
          }
          return;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selection,
    draft,
    display.scaleFactor,
    selectedIndex,
    annotator.items.length,
    isDraggingSelect,
    errorMsg,
    overlayMode,
    longshotActive,
    pixelInfo.hex,
    closeOverlay,
    exportCapture,
    handleDispatchMode,
    isRegionPicker,
    starting,
    finishing,
    startRegion,
    commitCurrentPendingText,
    cancelCurrentPendingText,
  ]);

  const samplePixel = (clientX: number, clientY: number) => {
    const bg = bgCanvasRef.current;
    if (!bg) return;
    const ctx = bg.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    const px = Math.max(0, Math.min(bg.width - 1, Math.round(clientX * display.scaleFactor)));
    const py = Math.max(0, Math.min(bg.height - 1, Math.round(clientY * display.scaleFactor)));
    const data = ctx.getImageData(px, py, 1, 1).data;
    setPixelInfo({
      hex: rgbToHex(data[0], data[1], data[2]),
      rgb: `RGB(${data[0]}, ${data[1]}, ${data[2]})`,
    });
  };

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || starting) return;
    const x = e.clientX;
    const y = e.clientY;

    // Clicking anywhere outside the active text editor commits the text cleanly
    // and keeps the user inside the screenshot overlay.
    if (pendingTextRef.current) {
      e.preventDefault();
      commitCurrentPendingText(false);
      return;
    }

    const handle = tool === 'select' && selection && selection.w > 10 && selection.h > 10
      ? selectionHit(selection, x, y) : null;

    // In any annotation tool state (when not actively drawing or editing text),
    // grabbing a movable annotation's hit zone selects and drags it instead of
    // accidentally starting a new shape or text box.
    if (selection && !isDraggingSelect && !draft && (!handle || handle === 'move')) {
      const hitIdx = hitTestAnnotations(annotator.items, x, y, {
        measureText: measureOverlayText(),
      });
      if (hitIdx !== -1) {
        e.preventDefault();
        setSelectedIndex(hitIdx);
        setHoveredAnnotationIndex(hitIdx);
        const nextDrag = { index: hitIdx, startX: x, startY: y, dx: 0, dy: 0 };
        dragAnnotationRef.current = nextDrag;
        setDragAnnotation(nextDrag);
        return;
      }
    }

    if (selectedIndex !== null) {
      setSelectedIndex(null);
    }

    if (!selection || tool === 'select') {
      if (selection && handle) {
        e.preventDefault();
        dragOriginRef.current = { x, y };
        selectionDrag.current = { box: selection, handle };
        setIsDraggingSelect(true);
        return;
      }
      // Preserve hovered window BEFORE calling setSelection so single-click snap works!
      snappedWindowRef.current = hoveredWindow;
      dragOriginRef.current = { x, y };
      setIsDraggingSelect(true);
      setSelection({ x, y, w: 0, h: 0 });
      return;
    }

    if (tool === 'step') {
      setAnnotator((prev) =>
        pushAnnotation(prev, {
          kind: 'step',
          x,
          y,
          number: nextStepNumber(prev),
          color,
        }),
      );
      return;
    }

    if (tool === 'text') {
      const nextSession = createPendingTextSession(
        nextTextIdRef.current++,
        x,
        y,
        selection,
        textFontSize,
      );
      if (!nextSession) return;
      // Prevent default mousedown focus shift so the newly mounted textarea stays focused.
      e.preventDefault();
      isComposingRef.current = false;
      updatePendingText(nextSession);
      return;
    }

    if (tool === 'rect') {
      setDraft({ kind: 'rect', x, y, w: 0, h: 0, color, strokeWidth, radius: 6 });
    } else if (tool === 'arrow') {
      setDraft({ kind: 'arrow', x1: x, y1: y, x2: x, y2: y, color, strokeWidth });
    } else if (tool === 'brush') {
      setDraft({ kind: 'brush', points: [{ x, y }], color, strokeWidth });
    } else if (tool === 'mosaic') {
      setDraft({ kind: 'mosaic', x, y, w: 0, h: 0, blockSize: 12 });
    }
  };

  const onMouseMove = (e: React.MouseEvent) => {
    const x = e.clientX;
    const y = e.clientY;
    setCursor({ x, y });
    if (!selection && !isRecordingPicker) {
      samplePixel(x, y);
    }

    if (dragAnnotationRef.current) {
      const current = dragAnnotationRef.current;
      const updated = {
        ...current,
        dx: x - current.startX,
        dy: y - current.startY,
      };
      dragAnnotationRef.current = updated;
      setDragAnnotation(updated);
      return;
    }

    if (isDraggingSelect && dragOriginRef.current) {
      const origin = dragOriginRef.current;
      const drag = selectionDrag.current;
      if (drag) {
        setSelection(adjustSelection(
          drag.box, drag.handle, x - origin.x, y - origin.y, window.innerWidth, window.innerHeight,
        ));
        return;
      }
      setSelection(
        clampSelectionToDisplay(
          { x: origin.x, y: origin.y, w: x - origin.x, h: y - origin.y },
          window.innerWidth,
          window.innerHeight,
        ),
      );
      return;
    }

    if (draft) {
      if (draft.kind === 'rect' || draft.kind === 'mosaic') {
        setDraft({ ...draft, w: x - draft.x, h: y - draft.y });
      } else if (draft.kind === 'arrow') {
        setDraft({ ...draft, x2: x, y2: y });
      } else if (draft.kind === 'brush') {
        setDraft({ ...draft, points: [...draft.points, { x, y }] });
      }
      return;
    }

    if (selection && !pendingTextRef.current && annotator.items.length > 0) {
      const hitIdx = hitTestAnnotations(annotator.items, x, y, {
        measureText: measureOverlayText(),
      });
      setHoveredAnnotationIndex((prev) => (prev === hitIdx ? prev : hitIdx));
    } else if (hoveredAnnotationIndex !== -1) {
      setHoveredAnnotationIndex(-1);
    }
  };

  const onMouseUp = () => {
    if (finishAnnotationDrag()) {
      return;
    }

    if (isDraggingSelect) {
      setIsDraggingSelect(false);
      dragOriginRef.current = null;
      if (selectionDrag.current) {
        selectionDrag.current = null;
        return;
      }
      // Single click snaps to the hovered window captured at mouseDown
      const snapTarget = snappedWindowRef.current;
      snappedWindowRef.current = null;
      windowSelection.current = null;
      let area = selection;
      if (selection && selection.w < 6 && selection.h < 6 && snapTarget) {
        area = clampSelectionToDisplay(
          { x: snapTarget.x, y: snapTarget.y, w: snapTarget.width, h: snapTarget.height },
          window.innerWidth,
          window.innerHeight,
        );
        windowSelection.current = { area, id: snapTarget.id };
      } else if (selection && (selection.w < 4 || selection.h < 4)) {
        area = null;
      }
      setSelection(area);
      if (overlayMode === 'longshot' && area) void startRegion(area);
      return;
    }

    if (draft) {
      const isTinyShape =
        (draft.kind === 'rect' && Math.abs(draft.w) < 2 && Math.abs(draft.h) < 2) ||
        (draft.kind === 'mosaic' && Math.abs(draft.w) < 2 && Math.abs(draft.h) < 2) ||
        (draft.kind === 'arrow' && Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1) < 2);
      if (!isTinyShape) {
        setAnnotator((prev) => pushAnnotation(prev, draft));
      }
      setDraft(null);
    }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (!selection || isDraggingSelect || draft || pendingTextRef.current) return;
    const hitIdx = hitTestAnnotations(annotator.items, e.clientX, e.clientY, {
      measureText: measureOverlayText(),
    });
    if (hitIdx === -1) return;
    const hitItem = annotator.items[hitIdx];
    if (hitItem.kind !== 'text') return;

    e.preventDefault();
    e.stopPropagation();
    setColor(hitItem.color);
    setStrokeWidth(strokeWidthForFontSize(hitItem.fontSize));
    setSelectedIndex(null);
    setHoveredAnnotationIndex(-1);
    isComposingRef.current = false;
    updatePendingText(createEditTextSession(nextTextIdRef.current++, hitIdx, hitItem, selection));
  };

  if (errorMsg) {
    return (
      <div className="hig-window flex h-full w-full items-center justify-center p-6">
        <div className="hig-glass max-w-sm rounded-2xl p-5 text-center">
          <h2 className="text-sm font-semibold">{permissionUrl ? '需要系统权限' : '无法获取屏幕内容'}</h2>
          <p className="mt-2 text-xs" style={{ color: 'var(--glint-text-secondary)' }}>
            {errorMsg}
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <button type="button" className="hig-btn" onClick={closeOverlay}>
              取消
            </button>
            {permissionUrl && (
              <button
                type="button"
                className="hig-btn hig-btn-primary"
                onClick={async () => {
                  await invokeCommand('open_permission_settings', { permission: permissionUrl });
                  await closeOverlay();
                }}
              >
                前往系统设置授权
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (longshot) {
    const finish = async (saveToDisk: boolean) => {
      setFinishing(true);
      try {
        await invokeCommand('finish_longshot', { saveToDisk });
        await invokeCommand('close_overlay_windows');
      } catch (e) {
        setActionError(formatBridgeError(e));
        setFinishing(false);
      }
    };
    const hint = longshot.stoppedReason === 'interrupted'
      ? '采集中断，可保存已截内容'
      : longshot.stopped
        ? '已达上限，可保存或复制'
        : longshot.needsOverlap
          ? '请往回滚一点，重新对齐'
          : longshot.frameCount === 1
            ? '在选区内向下滚动，自动拼接'
            : '继续向下滚动，或完成截图';

    return (
      <div className="flex h-full w-full items-center justify-center bg-transparent p-1">
        <div
          className="hig-glass flex w-full items-center gap-2 whitespace-nowrap rounded-2xl px-3.5 py-2"
          data-tauri-drag-region
        >
          <div className="pointer-events-none min-w-0 flex-1">
            <div className="text-[13px] font-medium tabular-nums">
              滚动截图 · {longshot.totalHeight.toLocaleString()} px
            </div>
            <div
              className="truncate text-[11px]"
              style={{ color: actionError || longshot.needsOverlap ? 'var(--glint-warning)' : 'var(--glint-text-secondary)' }}
            >
              {finishing ? '正在生成长图…' : actionError ?? hint}
            </div>
          </div>
          <button type="button" className="hig-btn" disabled={finishing} onClick={closeOverlay}>
            取消
          </button>
          <button type="button" className="hig-btn" disabled={finishing} onClick={() => finish(true)}>
            保存
          </button>
          <button type="button" className="hig-btn hig-btn-primary" disabled={finishing} onClick={() => finish(false)}>
            完成复制
          </button>
        </div>
      </div>
    );
  }

  const adjustable = selection && selection.w > 10 && selection.h > 10 && tool === 'select' && !pendingText;
  const hit = selectionDrag.current?.handle ?? (adjustable && !isDraggingSelect
    ? selectionHit(selection, cursor.x, cursor.y) : null);
  const overlayCursorClass = dragAnnotation
    ? 'cursor-grabbing'
    : hoveredAnnotationIndex !== -1 && !draft && !pendingText && !isDraggingSelect
      ? 'cursor-move'
      : tool === 'text' && selection && !pendingText
        ? 'cursor-text'
        : 'cursor-crosshair';

  return (
    <div
      className={`fixed inset-0 overflow-hidden ${overlayCursorClass}`}
      style={{ cursor: hit && !dragAnnotation ? (hit === 'move' ? 'move' : hit + '-resize') : undefined }}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={onMouseUp}
      onDoubleClick={onDoubleClick}
    >
      {actionError && (
        <div
          className="hig-glass fixed left-1/2 top-4 z-50 -translate-x-1/2 rounded-full px-4 py-1.5 text-xs font-medium"
          style={{ color: 'var(--glint-danger)' }}
        >
          {actionError}
        </div>
      )}
      <canvas ref={bgCanvasRef} className="fixed inset-0 h-full w-full" />
      <canvas ref={drawCanvasRef} className="pointer-events-none fixed inset-0 h-full w-full" />

      {/* Dimmed backdrop outside selection */}
      <div
        className="pointer-events-none fixed inset-0"
        style={{
          background: 'rgba(0, 0, 0, 0.34)',
          clipPath: selection
            ? `polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% ${selection.y}px, ${selection.x}px ${selection.y}px, ${selection.x}px ${selection.y + selection.h}px, ${selection.x + selection.w}px ${selection.y + selection.h}px, ${selection.x + selection.w}px ${selection.y}px, 0% ${selection.y}px)`
            : undefined,
        }}
      />

      {/* Smart hovered window outline */}
      {hoveredWindow && !selection && (
        <div
          className="pointer-events-none fixed rounded-md"
          style={{
            left: hoveredWindow.x,
            top: hoveredWindow.y,
            width: hoveredWindow.width,
            height: hoveredWindow.height,
            border: '2px solid var(--glint-accent)',
            boxShadow: '0 0 0 1px rgba(255,255,255,0.45) inset',
          }}
        />
      )}

      {/* Active selection border + non-occluding dimension pill */}
      {selection && selection.w > 2 && selection.h > 2 && (() => {
        const dimLabel = `${Math.round(selection.w * display.scaleFactor)} × ${Math.round(selection.h * display.scaleFactor)} px${isRecordingPicker ? ' · 录屏区域' : overlayMode === 'longshot' ? ' · 滚动截图' : ''}`;
        const viewport = { width: window.innerWidth, height: window.innerHeight };
        let activeToolbarRect: RectBox | null = null;
        if (!isDraggingSelect && selection.w > 10 && selection.h > 10) {
          if (isRecordingPicker) {
            activeToolbarRect = {
              x: Math.max(12, Math.min(selection.x, viewport.width - 420)),
              y: Math.max(12, Math.min(selection.y + selection.h + 10, viewport.height - 60)),
              width: 408,
              height: 44,
            };
          } else if (!isRegionPicker) {
            activeToolbarRect = computeAnnotationToolbarRect(
              selection.x + selection.w - 560,
              selection.y + selection.h + 10,
              viewport.width,
              viewport.height,
              tool !== 'select',
            );
          }
        }
        const badgeLayout = computeDimensionBadgeLayout({
          selection,
          viewport,
          badgeSize: {
            width: estimateDimensionBadgeWidth(dimLabel),
            height: DEFAULT_DIMENSION_BADGE_SIZE.height,
          },
          toolbarRect: activeToolbarRect,
          cursor,
        });
        return (
          <>
            <div
              className="pointer-events-none fixed"
              style={{
                left: selection.x,
                top: selection.y,
                width: selection.w,
                height: selection.h,
                border: '1.5px solid var(--glint-accent)',
              }}
            />
            {adjustable && (!isDraggingSelect || selectionDrag.current) && selectionHandles.map((handle) => (
              <span
                key={handle}
                aria-hidden="true"
                className="pointer-events-none fixed size-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white shadow-sm"
                style={{
                  background: 'var(--glint-accent)',
                  left: selection.x + selection.w * (handle.includes('w') ? 0 : handle.includes('e') ? 1 : 0.5),
                  top: selection.y + selection.h * (handle.includes('n') ? 0 : handle.includes('s') ? 1 : 0.5),
                }}
              />
            ))}
            <div
              className="hig-glass pointer-events-none fixed z-30 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium tabular-nums transition-opacity duration-150"
              style={{
                left: badgeLayout.left,
                top: badgeLayout.top,
                opacity: badgeLayout.faded ? 0.25 : badgeLayout.translucent ? 0.78 : 1,
              }}
            >
              {dimLabel}
            </div>
          </>
        );
      })()}

      {/* Inline text editor */}
      {pendingText && (
        <div
          className="fixed z-50"
          style={{
            left: pendingText.boxX,
            top: pendingText.boxY,
            maxWidth: pendingText.maxWidth,
          }}
          onMouseDown={(e) => e.stopPropagation()}
          onMouseMove={(e) => e.stopPropagation()}
          onMouseUp={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <div
            className="relative grid rounded-md"
            style={{
              minWidth: Math.min(180, pendingText.maxWidth),
              maxWidth: pendingText.maxWidth,
              background: textBackground(color),
              border: `${TEXT_EDITOR_BORDER}px solid var(--glint-accent)`,
              boxShadow: '0 6px 20px rgba(0, 0, 0, 0.24), 0 0 0 2px var(--glint-accent-soft)',
            }}
          >
            <div
              aria-hidden="true"
              className="pointer-events-none invisible whitespace-pre-wrap break-words"
              style={{
                gridArea: '1 / 1',
                padding: `${TEXT_EDITOR_PAD_Y}px ${TEXT_EDITOR_PAD_X}px`,
                fontSize: textFontSize,
                lineHeight: `${textLineHeight}px`,
                fontWeight: 600,
                fontFamily: ANNOTATION_TEXT_FONT,
                maxHeight: Math.max(textLineHeight + TEXT_EDITOR_PAD_Y * 2, pendingText.maxHeight - TEXT_EDITOR_BORDER * 2),
                overflow: 'hidden',
              }}
            >
              {(pendingText.value || '输入文字') + (pendingText.value.endsWith('\n') ? ' ' : '')}
            </div>
            <textarea
              ref={textInputRef}
              autoFocus
              rows={1}
              spellCheck={false}
              value={pendingText.value}
              placeholder="输入文字"
              onCompositionStart={() => {
                isComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false;
                lastCompositionEndAtRef.current = Date.now();
              }}
              onChange={(e) => {
                const nextValue = e.target.value;
                updatePendingText(
                  pendingTextRef.current
                    ? { ...pendingTextRef.current, value: nextValue }
                    : null,
                );
              }}
              onKeyDown={(e) => {
                const action = resolveTextEditorKeyAction(
                  {
                    key: e.key,
                    keyCode: e.keyCode,
                    shiftKey: e.shiftKey,
                    metaKey: e.metaKey,
                    ctrlKey: e.ctrlKey,
                    altKey: e.altKey,
                    repeat: e.repeat,
                    isComposing: e.nativeEvent.isComposing,
                    nativeEvent: {
                      isComposing: e.nativeEvent.isComposing,
                      keyCode: e.nativeEvent.keyCode,
                    },
                  },
                  {
                    isComposing: isComposingRef.current,
                    lastCompositionEndAt: lastCompositionEndAtRef.current,
                    now: Date.now(),
                  },
                );

                // Always isolate text-editor key events from the window shortcut handler.
                e.stopPropagation();
                e.nativeEvent.stopPropagation();

                if (action === 'ime-ignore' || action === 'newline' || action === 'typing') {
                  return;
                }

                e.preventDefault();
                e.nativeEvent.stopImmediatePropagation?.();

                if (action === 'commit') {
                  commitCurrentPendingText(true);
                } else if (action === 'cancel') {
                  cancelCurrentPendingText(true);
                }
              }}
              className="m-0 block w-full resize-none border-0 bg-transparent outline-none placeholder:text-current placeholder:opacity-75"
              style={{
                gridArea: '1 / 1',
                height: '100%',
                maxHeight: Math.max(textLineHeight + TEXT_EDITOR_PAD_Y * 2, pendingText.maxHeight - TEXT_EDITOR_BORDER * 2),
                padding: `${TEXT_EDITOR_PAD_Y}px ${TEXT_EDITOR_PAD_X}px`,
                fontSize: textFontSize,
                lineHeight: `${textLineHeight}px`,
                fontWeight: 600,
                fontFamily: ANNOTATION_TEXT_FONT,
                color,
                overflow: 'auto',
                userSelect: 'text',
                WebkitUserSelect: 'text',
              }}
            />
          </div>
          <div
            className="hig-glass pointer-events-none inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-0.5 text-[10px] font-medium"
            style={{
              color: 'var(--glint-text-secondary)',
              ...(pendingText.boxY + textLineHeight + 48 > window.innerHeight
                ? { position: 'absolute', bottom: '100%', left: 0, marginBottom: 4 }
                : { marginTop: 4 }),
            }}
          >
            <span>Enter 确认</span>
            <span aria-hidden="true">·</span>
            <span>{isWindows ? 'Shift+Enter' : '⇧Enter'} 换行</span>
            <span aria-hidden="true">·</span>
            <span>Esc 取消</span>
          </div>
        </div>
      )}

      {isRegionPicker && !selection && !actionError && (
        <div className="hig-glass pointer-events-none fixed left-1/2 top-8 z-40 flex -translate-x-1/2 items-center gap-3 rounded-xl px-4 py-3 text-[13px]">
          {isRecordingPicker && <span className="size-2.5 rounded-full bg-red-500" />}
          {isRecordingPicker ? '拖动框选录屏区域，或点按窗口' : '框选滚动区域，松手后向下滚动'}
          <span className="hig-kbd">Esc 取消</span>
        </div>
      )}
      {!selection && !isRecordingPicker && (
        <PixelLoupe
          sourceCanvas={bgCanvasRef.current}
          cursorX={cursor.x}
          cursorY={cursor.y}
          scaleFactor={display.scaleFactor}
          hexColor={pixelInfo.hex}
          rgbLabel={pixelInfo.rgb}
          copiedHex={copiedHex}
        />
      )}

      {selection && !isDraggingSelect && selection.w > 10 && selection.h > 10 && isRecordingPicker && (
        <div
          className="hig-glass fixed z-40 flex items-center gap-3 rounded-xl px-3 py-2 text-[12px]"
          style={{
            left: Math.max(12, Math.min(selection.x, window.innerWidth - 420)),
            top: Math.max(12, Math.min(selection.y + selection.h + 10, window.innerHeight - 60)),
          }}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <span style={{ color: 'var(--glint-text-secondary)' }}>拖动边框调整，框外重选</span>
          <button type="button" className="hig-btn" onClick={closeOverlay} disabled={starting}>取消</button>
          <button type="button" className="hig-btn hig-btn-primary" onClick={() => startRegion()} disabled={starting}>
            {starting ? '正在启动…' : '开始录屏'}
            <span aria-hidden="true">↵</span>
          </button>
        </div>
      )}

      {starting && !isRecordingPicker && (
        <div className="hig-glass fixed left-1/2 top-8 z-50 -translate-x-1/2 rounded-xl px-4 py-2">
          正在准备滚动截图…
        </div>
      )}
      {selection && !isDraggingSelect && selection.w > 10 && selection.h > 10 && !isRegionPicker && !starting && (
        <AnnotationToolbar
          x={selection.x + selection.w - 560}
          y={selection.y + selection.h + 10}
          activeTool={tool}
          color={color}
          strokeWidth={strokeWidth}
          canUndo={canUndo(annotator) || Boolean(pendingText)}
          canRedo={canRedo(annotator)}
          onSelectTool={(nextTool) => {
            if (pendingTextRef.current && nextTool !== 'text') {
              commitCurrentPendingText(false);
            }
            setTool(nextTool);
          }}
          onSelectColor={setColor}
          onSelectStrokeWidth={setStrokeWidth}
          onUndo={() => {
            if (pendingTextRef.current) {
              cancelCurrentPendingText(false);
              return;
            }
            setSelectedIndex(null);
            setHoveredAnnotationIndex(-1);
            setAnnotator((prev) => undo(prev));
          }}
          onRedo={() => {
            if (pendingTextRef.current) {
              commitCurrentPendingText(false);
            }
            setSelectedIndex(null);
            setHoveredAnnotationIndex(-1);
            setAnnotator((prev) => redo(prev));
          }}
          onOcr={() => handleDispatchMode('ocr')}
          onLongshot={() => startRegion()}
          onBeautify={() => handleDispatchMode('beautify')}
          onPin={() => handleDispatchMode('pin')}
          onSave={() => exportCapture(true)}
          onCopy={() => exportCapture(false)}
          onCancel={closeOverlay}
        />
      )}
    </div>
  );
}
