export type AnnotationTool =
  | 'select'
  | 'rect'
  | 'arrow'
  | 'brush'
  | 'mosaic'
  | 'text'
  | 'step';

export type Annotation =
  | {
      kind: 'rect';
      x: number;
      y: number;
      w: number;
      h: number;
      color: string;
      strokeWidth: number;
      radius?: number;
    }
  | {
      kind: 'arrow';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color: string;
      strokeWidth: number;
    }
  | {
      kind: 'brush';
      points: Array<{ x: number; y: number }>;
      color: string;
      strokeWidth: number;
    }
  | {
      kind: 'mosaic';
      x: number;
      y: number;
      w: number;
      h: number;
      blockSize: number;
    }
  | {
      kind: 'text';
      x: number;
      y: number;
      text: string;
      color: string;
      fontSize: number;
      maxWidth?: number;
    }
  | {
      kind: 'step';
      x: number;
      y: number;
      number: number;
      color: string;
    };

export interface AnnotatorState {
  items: Annotation[];
  /** Previous `items` snapshots for atomic undo (supports push, move, edit, delete). */
  history: Annotation[][];
  /** Future `items` snapshots for atomic redo. */
  redoStack: Annotation[][];
}

export interface TextBoundingBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type TextMeasureFn = (text: string, font: string) => number;

export interface HitTestOptions {
  rectTolerance?: number;
  arrowTolerance?: number;
  textPadding?: number;
  stepRadius?: number;
  measureText?: TextMeasureFn;
}

export const RECT_EDGE_HIT_TOLERANCE = 7;
export const ARROW_HIT_TOLERANCE = 8;
export const TEXT_HIT_PADDING = 6;
export const STEP_HIT_RADIUS = 16;

export const ANNOTATION_COLORS = [
  '#FF3B30', // System Red
  '#FF9500', // System Orange
  '#FFCC00', // System Yellow
  '#34C759', // System Green
  '#007AFF', // System Blue
  '#1D1D1F', // Ink Black
] as const;

export const STROKE_WIDTHS = [2, 4, 7] as const;

export const ANNOTATION_TEXT_FONT =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif';

export const TEXT_LINE_HEIGHT_RATIO = 1.35;
export const TEXT_PAD_X = 6;
export const TEXT_PAD_Y = 4;

export function textBackground(color: string): string {
  return color.toUpperCase() === '#1D1D1F' ? '#FFFFFF' : '#101114';
}

export function fontSizeForStrokeWidth(strokeWidth: number): number {
  if (strokeWidth <= 2) return 14;
  if (strokeWidth <= 4) return 18;
  return 24;
}

export function strokeWidthForFontSize(fontSize: number): number {
  if (fontSize <= 14) return 2;
  if (fontSize <= 18) return 4;
  return 7;
}

export function createAnnotatorState(): AnnotatorState {
  return { items: [], history: [], redoStack: [] };
}

export function canUndo(state: AnnotatorState): boolean {
  return state.history.length > 0;
}

export function canRedo(state: AnnotatorState): boolean {
  return state.redoStack.length > 0;
}

export function nextStepNumber(state: AnnotatorState): number {
  let maxStep = 0;
  for (const item of state.items) {
    if (item.kind === 'step' && item.number > maxStep) {
      maxStep = item.number;
    }
  }
  return maxStep + 1;
}

export function pushAnnotation(state: AnnotatorState, item: Annotation): AnnotatorState {
  return {
    items: [...state.items, item],
    history: [...state.history, state.items],
    redoStack: [],
  };
}

export function translateAnnotation(item: Annotation, dx: number, dy: number): Annotation {
  switch (item.kind) {
    case 'rect':
    case 'mosaic':
    case 'text':
    case 'step':
      return { ...item, x: item.x + dx, y: item.y + dy };
    case 'arrow':
      return {
        ...item,
        x1: item.x1 + dx,
        y1: item.y1 + dy,
        x2: item.x2 + dx,
        y2: item.y2 + dy,
      };
    case 'brush':
      return {
        ...item,
        points: item.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
      };
  }
}

export function previewMoveAnnotation(
  items: readonly Annotation[],
  index: number,
  dx: number,
  dy: number,
): Annotation[] {
  if (index < 0 || index >= items.length || (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6)) {
    return items as Annotation[];
  }
  return items.map((item, i) => (i === index ? translateAnnotation(item, dx, dy) : item));
}

export function moveAnnotation(
  state: AnnotatorState,
  index: number,
  dx: number,
  dy: number,
): AnnotatorState {
  if (index < 0 || index >= state.items.length) return state;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return state;
  return {
    items: state.items.map((item, i) => (i === index ? translateAnnotation(item, dx, dy) : item)),
    history: [...state.history, state.items],
    redoStack: [],
  };
}

export function deleteAnnotation(state: AnnotatorState, index: number): AnnotatorState {
  if (index < 0 || index >= state.items.length) return state;
  return {
    items: state.items.filter((_, i) => i !== index),
    history: [...state.history, state.items],
    redoStack: [],
  };
}

function annotationsEqual(a: Annotation, b: Annotation): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case 'rect': {
      const bb = b as Extract<Annotation, { kind: 'rect' }>;
      return (
        a.x === bb.x &&
        a.y === bb.y &&
        a.w === bb.w &&
        a.h === bb.h &&
        a.color === bb.color &&
        a.strokeWidth === bb.strokeWidth &&
        a.radius === bb.radius
      );
    }
    case 'arrow': {
      const bb = b as Extract<Annotation, { kind: 'arrow' }>;
      return (
        a.x1 === bb.x1 &&
        a.y1 === bb.y1 &&
        a.x2 === bb.x2 &&
        a.y2 === bb.y2 &&
        a.color === bb.color &&
        a.strokeWidth === bb.strokeWidth
      );
    }
    case 'text': {
      const bb = b as Extract<Annotation, { kind: 'text' }>;
      return (
        a.x === bb.x &&
        a.y === bb.y &&
        a.text === bb.text &&
        a.color === bb.color &&
        a.fontSize === bb.fontSize &&
        a.maxWidth === bb.maxWidth
      );
    }
    case 'step': {
      const bb = b as Extract<Annotation, { kind: 'step' }>;
      return a.x === bb.x && a.y === bb.y && a.number === bb.number && a.color === bb.color;
    }
    case 'mosaic': {
      const bb = b as Extract<Annotation, { kind: 'mosaic' }>;
      return (
        a.x === bb.x &&
        a.y === bb.y &&
        a.w === bb.w &&
        a.h === bb.h &&
        a.blockSize === bb.blockSize
      );
    }
    case 'brush': {
      const bb = b as Extract<Annotation, { kind: 'brush' }>;
      return (
        a.color === bb.color &&
        a.strokeWidth === bb.strokeWidth &&
        a.points.length === bb.points.length &&
        a.points.every((p, i) => p.x === bb.points[i].x && p.y === bb.points[i].y)
      );
    }
  }
}

export function updateAnnotation(
  state: AnnotatorState,
  index: number,
  updated: Annotation,
): AnnotatorState {
  if (index < 0 || index >= state.items.length) return state;
  if (annotationsEqual(state.items[index], updated)) return state;
  return {
    items: state.items.map((item, i) => (i === index ? updated : item)),
    history: [...state.history, state.items],
    redoStack: [],
  };
}

export function undo(state: AnnotatorState): AnnotatorState {
  if (state.history.length === 0) return state;
  const previousItems = state.history[state.history.length - 1];
  return {
    items: previousItems,
    history: state.history.slice(0, -1),
    redoStack: [state.items, ...state.redoStack],
  };
}

export function redo(state: AnnotatorState): AnnotatorState {
  if (state.redoStack.length === 0) return state;
  const [nextItems, ...rest] = state.redoStack;
  return {
    items: nextItems,
    history: [...state.history, state.items],
    redoStack: rest,
  };
}

export function isMovableAnnotation(item: Annotation): boolean {
  return (
    item.kind === 'rect' ||
    item.kind === 'arrow' ||
    item.kind === 'text' ||
    item.kind === 'step'
  );
}

export function distancePointToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    return Math.hypot(px - x1, py - y1);
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

function isPointInTriangle(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): boolean {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function estimateTextWidthFallback(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of Array.from(text)) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x7f) {
      if ('ilI1.,:;|\'!` '.includes(ch)) {
        width += fontSize * 0.34;
      } else if ('WM@#%&'.includes(ch)) {
        width += fontSize * 0.85;
      } else {
        width += fontSize * 0.58;
      }
    } else {
      width += fontSize;
    }
  }
  return width;
}

function wrapLineWithMeasure(
  line: string,
  maxWidthPx: number,
  measureWidth: (s: string) => number,
): string[] {
  if (!line || maxWidthPx <= 0) {
    return [line];
  }
  if (measureWidth(line) <= maxWidthPx) {
    return [line];
  }
  const wrapped: string[] = [];
  let current = '';
  for (const ch of Array.from(line)) {
    const candidate = current + ch;
    if (current.length > 0 && measureWidth(candidate) > maxWidthPx) {
      wrapped.push(current);
      current = ch;
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) {
    wrapped.push(current);
  }
  return wrapped;
}

export function layoutTextAnnotation(
  item: Extract<Annotation, { kind: 'text' }>,
  measureText?: TextMeasureFn,
): { lines: string[]; maxLineWidth: number; lineHeight: number } {
  const font = `600 ${item.fontSize}px ${ANNOTATION_TEXT_FONT}`;
  const measureWidth = measureText
    ? (s: string) => measureText(s, font)
    : (s: string) => estimateTextWidthFallback(s, item.fontSize);
  const lineHeight = Math.round(item.fontSize * TEXT_LINE_HEIGHT_RATIO);
  const maxWidth = item.maxWidth && item.maxWidth > 0 ? item.maxWidth : 0;

  const lines: string[] = [];
  for (const paragraph of item.text.split('\n')) {
    if (maxWidth > 0) {
      lines.push(...wrapLineWithMeasure(paragraph, maxWidth, measureWidth));
    } else {
      lines.push(paragraph);
    }
  }

  let maxLineWidth = 0;
  for (const line of lines) {
    const w = measureWidth(line);
    if (w > maxLineWidth) {
      maxLineWidth = w;
    }
  }

  return { lines, maxLineWidth, lineHeight };
}

export function getTextBoundingBox(
  item: Extract<Annotation, { kind: 'text' }>,
  measureText?: TextMeasureFn,
): TextBoundingBox {
  const layout = layoutTextAnnotation(item, measureText);
  return {
    x: item.x,
    y: item.y,
    w: Math.max(layout.maxLineWidth, item.fontSize),
    h: Math.max(1, layout.lines.length) * layout.lineHeight,
  };
}

export function createCanvasTextMeasurer(ctx: CanvasRenderingContext2D | null): TextMeasureFn | undefined {
  if (!ctx || typeof ctx.measureText !== 'function') {
    return undefined;
  }
  return (text: string, font: string) => {
    ctx.save();
    ctx.font = font;
    const width = ctx.measureText(text).width;
    ctx.restore();
    return width;
  };
}

export function hitTestAnnotation(
  item: Annotation,
  x: number,
  y: number,
  options?: HitTestOptions,
): boolean {
  switch (item.kind) {
    case 'rect': {
      const rx = Math.min(item.x, item.x + item.w);
      const ry = Math.min(item.y, item.y + item.h);
      const rw = Math.abs(item.w);
      const rh = Math.abs(item.h);
      if (rw < 1 && rh < 1) return false;

      const tol = options?.rectTolerance ?? Math.max(RECT_EDGE_HIT_TOLERANCE, item.strokeWidth / 2 + 4);
      if (x < rx - tol || x > rx + rw + tol || y < ry - tol || y > ry + rh + tol) {
        return false;
      }

      const dTop = distancePointToSegment(x, y, rx, ry, rx + rw, ry);
      const dBottom = distancePointToSegment(x, y, rx, ry + rh, rx + rw, ry + rh);
      const dLeft = distancePointToSegment(x, y, rx, ry, rx, ry + rh);
      const dRight = distancePointToSegment(x, y, rx + rw, ry, rx + rw, ry + rh);
      return Math.min(dTop, dBottom, dLeft, dRight) <= tol;
    }
    case 'arrow': {
      const tol = options?.arrowTolerance ?? Math.max(ARROW_HIT_TOLERANCE, item.strokeWidth / 2 + 5);
      if (distancePointToSegment(x, y, item.x1, item.y1, item.x2, item.y2) <= tol) {
        return true;
      }
      const angle = Math.atan2(item.y2 - item.y1, item.x2 - item.x1);
      const headLen = Math.max(12, item.strokeWidth * 4.2);
      const lx = item.x2 - headLen * Math.cos(angle - Math.PI / 6.5);
      const ly = item.y2 - headLen * Math.sin(angle - Math.PI / 6.5);
      const rx = item.x2 - headLen * Math.cos(angle + Math.PI / 6.5);
      const ry = item.y2 - headLen * Math.sin(angle + Math.PI / 6.5);
      if (isPointInTriangle(x, y, item.x2, item.y2, lx, ly, rx, ry)) {
        return true;
      }
      const dHead = Math.min(
        distancePointToSegment(x, y, item.x2, item.y2, lx, ly),
        distancePointToSegment(x, y, item.x2, item.y2, rx, ry),
        distancePointToSegment(x, y, lx, ly, rx, ry),
      );
      return dHead <= tol;
    }
    case 'text': {
      const pad = options?.textPadding ?? TEXT_HIT_PADDING;
      const box = getTextBoundingBox(item, options?.measureText);
      return (
        x >= box.x - pad &&
        x <= box.x + box.w + pad &&
        y >= box.y - pad &&
        y <= box.y + box.h + pad
      );
    }
    case 'step': {
      const radius = options?.stepRadius ?? STEP_HIT_RADIUS;
      return Math.hypot(x - item.x, y - item.y) <= radius;
    }
    default:
      return false;
  }
}

export function hitTestAnnotations(
  items: readonly Annotation[],
  x: number,
  y: number,
  options?: HitTestOptions,
): number {
  for (let i = items.length - 1; i >= 0; i--) {
    if (hitTestAnnotation(items[i], x, y, options)) {
      return i;
    }
  }
  return -1;
}

export function clampMosaicRect(
  x: number,
  y: number,
  w: number,
  h: number,
  maxW: number,
  maxH: number,
): { x: number; y: number; w: number; h: number } {
  const x1 = Math.max(0, Math.min(maxW, Math.round(Math.min(x, x + w))));
  const y1 = Math.max(0, Math.min(maxH, Math.round(Math.min(y, y + h))));
  const x2 = Math.max(0, Math.min(maxW, Math.round(Math.max(x, x + w))));
  const y2 = Math.max(0, Math.min(maxH, Math.round(Math.max(y, y + h))));
  return {
    x: x1,
    y: y1,
    w: Math.max(0, x2 - x1),
    h: Math.max(0, y2 - y1),
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  const rx = w < 0 ? x + w : x;
  const ry = h < 0 ? y + h : y;
  const rw = Math.abs(w);
  const rh = Math.abs(h);

  ctx.beginPath();
  ctx.moveTo(rx + radius, ry);
  ctx.arcTo(rx + rw, ry, rx + rw, ry + rh, radius);
  ctx.arcTo(rx + rw, ry + rh, rx, ry + rh, radius);
  ctx.arcTo(rx, ry + rh, rx, ry, radius);
  ctx.arcTo(rx, ry, rx + rw, ry, radius);
  ctx.closePath();
}

function applyMosaic(
  ctx: CanvasRenderingContext2D,
  rect: { x: number; y: number; w: number; h: number },
  blockSize: number,
): void {
  const safe = clampMosaicRect(
    rect.x,
    rect.y,
    rect.w,
    rect.h,
    ctx.canvas.width,
    ctx.canvas.height,
  );
  if (safe.w <= 0 || safe.h <= 0) return;

  const imgData = ctx.getImageData(safe.x, safe.y, safe.w, safe.h);
  const data = imgData.data;
  const bs = Math.max(4, Math.round(blockSize));

  for (let by = 0; by < safe.h; by += bs) {
    for (let bx = 0; bx < safe.w; bx += bs) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;

      const maxY = Math.min(by + bs, safe.h);
      const maxX = Math.min(bx + bs, safe.w);
      for (let py = by; py < maxY; py++) {
        for (let px = bx; px < maxX; px++) {
          const idx = (py * safe.w + px) * 4;
          r += data[idx];
          g += data[idx + 1];
          b += data[idx + 2];
          a += data[idx + 3];
          count++;
        }
      }

      if (count === 0) continue;
      const ar = Math.round(r / count);
      const ag = Math.round(g / count);
      const ab = Math.round(b / count);
      const aa = Math.round(a / count);

      for (let py = by; py < maxY; py++) {
        for (let px = bx; px < maxX; px++) {
          const idx = (py * safe.w + px) * 4;
          data[idx] = ar;
          data[idx + 1] = ag;
          data[idx + 2] = ab;
          data[idx + 3] = aa;
        }
      }
    }
  }

  ctx.putImageData(imgData, safe.x, safe.y);
}

function wrapCanvasLine(
  ctx: CanvasRenderingContext2D,
  line: string,
  maxWidthPx: number,
): string[] {
  if (typeof ctx.measureText !== 'function') {
    return [line];
  }
  return wrapLineWithMeasure(line, maxWidthPx, (s) => ctx.measureText(s).width);
}

export function renderAnnotations(
  ctx: CanvasRenderingContext2D,
  items: readonly Annotation[],
  scale = 1,
  offsetX = 0,
  offsetY = 0,
): void {
  for (const item of items) {
    ctx.save();
    switch (item.kind) {
      case 'mosaic': {
        applyMosaic(
          ctx,
          {
            x: (item.x - offsetX) * scale,
            y: (item.y - offsetY) * scale,
            w: item.w * scale,
            h: item.h * scale,
          },
          item.blockSize * scale,
        );
        break;
      }
      case 'rect': {
        ctx.strokeStyle = item.color;
        ctx.lineWidth = item.strokeWidth * scale;
        ctx.lineJoin = 'round';
        drawRoundedRect(
          ctx,
          (item.x - offsetX) * scale,
          (item.y - offsetY) * scale,
          item.w * scale,
          item.h * scale,
          (item.radius ?? 6) * scale,
        );
        ctx.stroke();
        break;
      }
      case 'arrow': {
        const x1 = (item.x1 - offsetX) * scale;
        const y1 = (item.y1 - offsetY) * scale;
        const x2 = (item.x2 - offsetX) * scale;
        const y2 = (item.y2 - offsetY) * scale;
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const headLen = Math.max(12, item.strokeWidth * 4.2) * scale;

        ctx.strokeStyle = item.color;
        ctx.fillStyle = item.color;
        ctx.lineWidth = item.strokeWidth * scale;
        ctx.lineCap = 'round';

        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2 - Math.cos(angle) * headLen * 0.6, y2 - Math.sin(angle) * headLen * 0.6);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(
          x2 - headLen * Math.cos(angle - Math.PI / 6.5),
          y2 - headLen * Math.sin(angle - Math.PI / 6.5),
        );
        ctx.lineTo(
          x2 - headLen * Math.cos(angle + Math.PI / 6.5),
          y2 - headLen * Math.sin(angle + Math.PI / 6.5),
        );
        ctx.closePath();
        ctx.fill();
        break;
      }
      case 'brush': {
        if (item.points.length < 2) break;
        ctx.strokeStyle = item.color;
        ctx.lineWidth = item.strokeWidth * scale;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(
          (item.points[0].x - offsetX) * scale,
          (item.points[0].y - offsetY) * scale,
        );
        for (let i = 1; i < item.points.length; i++) {
          ctx.lineTo(
            (item.points[i].x - offsetX) * scale,
            (item.points[i].y - offsetY) * scale,
          );
        }
        ctx.stroke();
        break;
      }
      case 'text': {
        const fontSize = item.fontSize * scale;
        const lineHeight = Math.round(item.fontSize * TEXT_LINE_HEIGHT_RATIO) * scale;
        const verticalHalfLeading = (lineHeight - fontSize) / 2;
        ctx.font = `600 ${fontSize}px ${ANNOTATION_TEXT_FONT}`;
        ctx.textBaseline = 'top';
        const maxWidthPx = item.maxWidth ? item.maxWidth * scale : 0;
        const lines: string[] = [];
        for (const paragraph of item.text.split('\n')) {
          if (maxWidthPx > 0) {
            lines.push(...wrapCanvasLine(ctx, paragraph, maxWidthPx));
          } else {
            lines.push(paragraph);
          }
        }
        const drawX = (item.x - offsetX) * scale;
        const baseDrawY = (item.y - offsetY) * scale;
        const width = lines.reduce((max, line) => Math.max(max, ctx.measureText(line).width), 0);
        ctx.fillStyle = textBackground(item.color);
        drawRoundedRect(
          ctx, drawX - TEXT_PAD_X * scale, baseDrawY - TEXT_PAD_Y * scale,
          width + TEXT_PAD_X * 2 * scale, lines.length * lineHeight + TEXT_PAD_Y * 2 * scale, 5 * scale,
        );
        ctx.fill();
        ctx.fillStyle = item.color;
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (line.length === 0) continue;
          const lineY = baseDrawY + i * lineHeight + verticalHalfLeading;
          ctx.fillText(line, drawX, lineY);
        }
        break;
      }
      case 'step': {
        const cx = (item.x - offsetX) * scale;
        const cy = (item.y - offsetY) * scale;
        const r = 13 * scale;
        ctx.fillStyle = item.color;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2 * scale;
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = `700 ${13 * scale}px -apple-system, "SF Pro Text", sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(item.number), cx, cy + 0.5 * scale);
        break;
      }
    }
    ctx.restore();
  }
}

export type AnnotationHighlightState = 'hover' | 'selected' | 'dragging';

function drawSelectionHandle(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  active: boolean,
): void {
  const r = (active ? 3.8 : 3.2) * scale;
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.22)';
  ctx.shadowBlur = 3 * scale;
  ctx.shadowOffsetY = 1 * scale;
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = active ? '#007AFF' : 'rgba(0, 122, 255, 0.85)';
  ctx.lineWidth = 1.5 * scale;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
}

/**
 * Renders subtle Apple HIG hover / selection affordance on the live overlay canvas.
 * Never called during PNG export or clipboard copy.
 */
export function renderAnnotationHighlight(
  ctx: CanvasRenderingContext2D,
  item: Annotation,
  state: AnnotationHighlightState,
  scale = 1,
  offsetX = 0,
  offsetY = 0,
  measureText?: TextMeasureFn,
): void {
  const isSelected = state === 'selected' || state === 'dragging';
  const accent = isSelected ? '#007AFF' : 'rgba(0, 122, 255, 0.72)';

  ctx.save();
  switch (item.kind) {
    case 'rect': {
      const rx = (Math.min(item.x, item.x + item.w) - offsetX) * scale;
      const ry = (Math.min(item.y, item.y + item.h) - offsetY) * scale;
      const rw = Math.abs(item.w) * scale;
      const rh = Math.abs(item.h) * scale;
      const pad = (item.strokeWidth / 2 + 2.5) * scale;
      const radius = ((item.radius ?? 6) + 2) * scale;

      ctx.strokeStyle = isSelected ? 'rgba(0, 122, 255, 0.24)' : 'rgba(0, 122, 255, 0.16)';
      ctx.lineWidth = 4.5 * scale;
      ctx.lineJoin = 'round';
      drawRoundedRect(ctx, rx - pad, ry - pad, rw + pad * 2, rh + pad * 2, radius);
      ctx.stroke();

      ctx.strokeStyle = accent;
      ctx.lineWidth = (isSelected ? 1.5 : 1.25) * scale;
      if (!isSelected) {
        ctx.setLineDash([4 * scale, 3 * scale]);
      }
      drawRoundedRect(ctx, rx - pad, ry - pad, rw + pad * 2, rh + pad * 2, radius);
      ctx.stroke();
      ctx.setLineDash([]);

      if (isSelected) {
        drawSelectionHandle(ctx, rx, ry, scale, true);
        drawSelectionHandle(ctx, rx + rw, ry, scale, true);
        drawSelectionHandle(ctx, rx, ry + rh, scale, true);
        drawSelectionHandle(ctx, rx + rw, ry + rh, scale, true);
      }
      break;
    }
    case 'arrow': {
      const x1 = (item.x1 - offsetX) * scale;
      const y1 = (item.y1 - offsetY) * scale;
      const x2 = (item.x2 - offsetX) * scale;
      const y2 = (item.y2 - offsetY) * scale;

      ctx.strokeStyle = isSelected ? 'rgba(0, 122, 255, 0.24)' : 'rgba(0, 122, 255, 0.16)';
      ctx.lineWidth = (item.strokeWidth + 7) * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.25 * scale;
      ctx.setLineDash([4 * scale, 3 * scale]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.setLineDash([]);

      drawSelectionHandle(ctx, x1, y1, scale, isSelected);
      drawSelectionHandle(ctx, x2, y2, scale, isSelected);
      break;
    }
    case 'text': {
      const box = getTextBoundingBox(item, measureText);
      const padX = TEXT_PAD_X;
      const padY = TEXT_PAD_Y;
      const bx = (box.x - padX - offsetX) * scale;
      const by = (box.y - padY - offsetY) * scale;
      const bw = (box.w + padX * 2) * scale;
      const bh = (box.h + padY * 2) * scale;

      ctx.fillStyle = isSelected ? 'rgba(0, 122, 255, 0.10)' : 'rgba(0, 122, 255, 0.06)';
      drawRoundedRect(ctx, bx, by, bw, bh, 5 * scale);
      ctx.fill();

      ctx.strokeStyle = accent;
      ctx.lineWidth = (isSelected ? 1.5 : 1.25) * scale;
      if (!isSelected) {
        ctx.setLineDash([4 * scale, 3 * scale]);
      }
      drawRoundedRect(ctx, bx, by, bw, bh, 5 * scale);
      ctx.stroke();
      ctx.setLineDash([]);

      if (isSelected) {
        drawSelectionHandle(ctx, bx, by, scale, true);
        drawSelectionHandle(ctx, bx + bw, by, scale, true);
        drawSelectionHandle(ctx, bx, by + bh, scale, true);
        drawSelectionHandle(ctx, bx + bw, by + bh, scale, true);
      }
      break;
    }
    case 'step': {
      const cx = (item.x - offsetX) * scale;
      const cy = (item.y - offsetY) * scale;
      const r = 17 * scale;

      ctx.strokeStyle = isSelected ? 'rgba(0, 122, 255, 0.24)' : 'rgba(0, 122, 255, 0.16)';
      ctx.lineWidth = 4 * scale;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = accent;
      ctx.lineWidth = (isSelected ? 1.75 : 1.35) * scale;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    default:
      break;
  }
  ctx.restore();
}
