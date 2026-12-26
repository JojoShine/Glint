import { isWindows } from '../../lib/tauri-bridge';
import type { ComponentType } from 'react';
import {
  ANNOTATION_COLORS,
  AnnotationTool,
  fontSizeForStrokeWidth,
  STROKE_WIDTHS,
} from '../../lib/canvas-annotator';
import { computeAnnotationToolbarRect } from './dimension-badge';

export interface AnnotationToolbarProps {
  x: number;
  y: number;
  activeTool: AnnotationTool;
  color: string;
  strokeWidth: number;
  canUndo: boolean;
  canRedo: boolean;
  onSelectTool: (tool: AnnotationTool) => void;
  onSelectColor: (color: string) => void;
  onSelectStrokeWidth: (width: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  onOcr: () => void;
  onLongshot: () => void;
  onBeautify: () => void;
  onPin: () => void;
  onSave: () => void;
  onCopy: () => void;
  onCancel: () => void;
}

interface IconProps {
  className?: string;
}

/**
 * Unified 18×18 Apple HIG / SF Symbols-inspired vector icon set.
 * Consistent 1.6px optical stroke weight and balanced visual box across all tools.
 */
function IconSelect({ className }: IconProps) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M4.6 2.8 L4.6 14.1 L8.0 11.2 L10.25 15.15 L11.85 14.25 L9.65 10.35 L14.0 10.35 Z"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function IconRect({ className }: IconProps) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect
        x="2.75"
        y="3.75"
        width="12.5"
        height="10.5"
        rx="2.25"
        stroke="currentColor"
        strokeWidth="1.6"
      />
    </svg>
  );
}

function IconArrow({ className }: IconProps) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <line
        x1="3.4"
        y1="14.6"
        x2="11.5"
        y2="6.5"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
      <path d="M14.8 3.2 L8.7 5.0 L10.9 7.1 L13.0 9.3 Z" fill="currentColor" />
    </svg>
  );
}

function IconBrush({ className }: IconProps) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M12.3 3.3 L14.7 5.7 L6.6 13.8 L3.2 14.8 L4.2 11.4 Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M10.4 5.2 L12.8 7.6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 4×4 staggered pixel-block mosaic matrix: instantly recognizable censoring / pixelation icon. */
function IconMosaic({ className }: IconProps) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {/* Row 0 */}
      <rect x="3" y="3" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.96" />
      <rect x="6" y="3" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.24" />
      <rect x="9" y="3" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.92" />
      <rect x="12" y="3" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.42" />
      {/* Row 1 */}
      <rect x="3" y="6" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.34" />
      <rect x="6" y="6" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.96" />
      <rect x="9" y="6" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.20" />
      <rect x="12" y="6" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.92" />
      {/* Row 2 */}
      <rect x="3" y="9" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.92" />
      <rect x="6" y="9" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.28" />
      <rect x="9" y="9" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.98" />
      <rect x="12" y="9" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.30" />
      {/* Row 3 */}
      <rect x="3" y="12" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.24" />
      <rect x="6" y="12" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.90" />
      <rect x="9" y="12" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.38" />
      <rect x="12" y="12" width="3" height="3" rx="0.45" fill="currentColor" opacity="0.96" />
      {/* Crisp subtle outer frame */}
      <rect
        x="2.25"
        y="2.25"
        width="13.5"
        height="13.5"
        rx="2.25"
        stroke="currentColor"
        strokeWidth="1.2"
        opacity="0.46"
      />
    </svg>
  );
}

function IconText({ className }: IconProps) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M3.75 5.1 V3.75 H14.25 V5.1"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <line
        x1="9"
        y1="3.75"
        x2="9"
        y2="14.25"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
      <line
        x1="6.75"
        y1="14.25"
        x2="11.25"
        y2="14.25"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Circled numeral "1" badge (① style) for step / numbered callout markers. */
function IconStepBadge({ className }: IconProps) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <circle cx="9" cy="9" r="6.75" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M7.55 6.95 L9.15 5.6 V12.35"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <line
        x1="7.45"
        y1="12.35"
        x2="10.85"
        y2="12.35"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconUndo({ className }: IconProps) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M6.25 4.25 L3.25 7.25 L6.25 10.25"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3.75 7.25 H10.5 C12.85 7.25 14.75 9.0 14.75 11.15 C14.75 13.15 13.0 14.5 10.9 14.5 H7.25"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconRedo({ className }: IconProps) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M11.75 4.25 L14.75 7.25 L11.75 10.25"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M14.25 7.25 H7.5 C5.15 7.25 3.25 9.0 3.25 11.15 C3.25 13.15 5.0 14.5 7.1 14.5 H10.75"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconOcr({ className }: IconProps) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M2.75 6 V4.25 C2.75 3.42 3.42 2.75 4.25 2.75 H6 M12 2.75 H13.75 C14.58 2.75 15.25 3.42 15.25 4.25 V6 M2.75 12 V13.75 C2.75 14.58 3.42 15.25 4.25 15.25 H6 M12 15.25 H13.75 C14.58 15.25 15.25 14.58 15.25 13.75 V12"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M5.75 6.75 H12.25 M5.75 9.25 H12.25 M5.75 11.75 H9.75"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconBeautify({ className }: IconProps) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect
        x="2.5"
        y="3.5"
        width="13"
        height="11"
        rx="2.5"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <rect
        x="5"
        y="6"
        width="8"
        height="6"
        rx="1.2"
        stroke="currentColor"
        strokeWidth="1.35"
        opacity="0.72"
      />
      <circle cx="6.7" cy="7.7" r="0.65" fill="currentColor" opacity="0.8" />
      <circle cx="8.45" cy="7.7" r="0.65" fill="currentColor" opacity="0.55" />
    </svg>
  );
}

function IconPin({ className }: IconProps) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M10.8 3.2 L14.8 7.2 L13.6 8.4 L12.5 8.1 L9.8 10.8 L10.2 12.3 L9.0 13.5 L4.5 9.0 L5.7 7.8 L7.2 8.2 L9.9 5.5 L9.6 4.4 Z"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinejoin="round"
      />
      <line
        x1="6.75"
        y1="11.25"
        x2="3.2"
        y2="14.8"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconSave({ className }: IconProps) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M9 3.25 V11.25 M6.1 8.55 L9 11.45 L11.9 8.55"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3.5 11.5 V13.25 C3.5 14.08 4.17 14.75 5 14.75 H13 C13.83 14.75 14.5 14.08 14.5 13.25 V11.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconCancel({ className }: IconProps) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M4.75 4.75 L13.25 13.25 M13.25 4.75 L4.75 13.25"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconCheck({ className }: IconProps) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M3.75 9.5 L7.25 13 L14.25 5.5"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export const TOOL_ITEMS: ReadonlyArray<{
  id: AnnotationTool;
  label: string;
  Icon: ComponentType<IconProps>;
}> = [
  { id: 'select', label: '选择区域', Icon: IconSelect },
  { id: 'rect', label: '矩形框', Icon: IconRect },
  { id: 'arrow', label: '箭头', Icon: IconArrow },
  { id: 'brush', label: '画笔', Icon: IconBrush },
  { id: 'mosaic', label: '打码（马赛克）', Icon: IconMosaic },
  { id: 'text', label: '文字', Icon: IconText },
  { id: 'step', label: '序号标记', Icon: IconStepBadge },
];

function TooltipPill({ label, placeBelow }: { label: string; placeBelow: boolean }) {
  return (
    <span
      role="tooltip"
      className={`hig-glass pointer-events-none absolute left-1/2 z-50 -translate-x-1/2 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium opacity-0 transition-opacity duration-150 group-hover:opacity-100 ${
        placeBelow ? 'top-full mt-1.5' : 'bottom-full mb-1.5'
      }`}
      style={{ color: 'var(--glint-text)' }}
    >
      {label}
    </span>
  );
}

export function AnnotationToolbar({
  x,
  y,
  activeTool,
  color,
  strokeWidth,
  canUndo,
  canRedo,
  onSelectTool,
  onSelectColor,
  onSelectStrokeWidth,
  onUndo,
  onRedo,
  onOcr,
  onLongshot,
  onBeautify,
  onPin,
  onSave,
  onCopy,
  onCancel,
}: AnnotationToolbarProps) {
  const rect = computeAnnotationToolbarRect(
    x,
    y,
    window.innerWidth,
    window.innerHeight,
    activeTool !== 'select',
  );
  const placeTooltipBelow = rect.y < 44;

  return (
    <div
      className="hig-glass fixed z-40 flex flex-col gap-1.5 rounded-xl px-2.5 py-2"
      style={{ left: rect.x, top: rect.y }}
      onMouseDown={(e) => {
        // Prevent toolbar clicks from bubbling to the capture canvas AND prevent
        // buttons from stealing focus from an active text editor or trapping Enter.
        e.preventDefault();
        e.stopPropagation();
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
      }}
    >
      <div className="flex items-center gap-0.5">
        {TOOL_ITEMS.map(({ id, label, Icon }) => {
          const active = activeTool === id;
          return (
            <button
              key={id}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={active}
              onClick={() => onSelectTool(id)}
              className={`group relative flex h-7 w-7 items-center justify-center rounded-[7px] transition-colors ${
                active ? '' : 'hover:bg-black/[0.06] dark:hover:bg-white/[0.11]'
              }`}
              style={{
                background: active ? 'var(--glint-accent-soft)' : 'transparent',
                color: active ? 'var(--glint-accent)' : 'var(--glint-text)',
                boxShadow: active ? 'inset 0 0 0 1px rgba(0, 122, 255, 0.28)' : 'none',
              }}
            >
              <Icon />
              <TooltipPill label={label} placeBelow={placeTooltipBelow} />
            </button>
          );
        })}

        <div className="mx-1.5 h-4 w-px" style={{ background: 'var(--glint-border-strong)' }} />

        <button
          type="button"
          title={isWindows ? '撤销 (Ctrl+Z)' : '撤销 (⌘Z)'}
          aria-label={isWindows ? '撤销 (Ctrl+Z)' : '撤销 (⌘Z)'}
          disabled={!canUndo}
          onClick={onUndo}
          className="group relative flex h-7 w-7 items-center justify-center rounded-[7px] transition-colors hover:bg-black/[0.06] disabled:pointer-events-none disabled:opacity-35 dark:hover:bg-white/[0.11]"
          style={{ color: 'var(--glint-text)' }}
        >
          <IconUndo />
          <TooltipPill label={isWindows ? '撤销 (Ctrl+Z)' : '撤销 (⌘Z)'} placeBelow={placeTooltipBelow} />
        </button>
        <button
          type="button"
          title={isWindows ? '重做 (Ctrl+Shift+Z)' : '重做 (⇧⌘Z)'}
          aria-label={isWindows ? '重做 (Ctrl+Shift+Z)' : '重做 (⇧⌘Z)'}
          disabled={!canRedo}
          onClick={onRedo}
          className="group relative flex h-7 w-7 items-center justify-center rounded-[7px] transition-colors hover:bg-black/[0.06] disabled:pointer-events-none disabled:opacity-35 dark:hover:bg-white/[0.11]"
          style={{ color: 'var(--glint-text)' }}
        >
          <IconRedo />
          <TooltipPill label={isWindows ? '重做 (Ctrl+Shift+Z)' : '重做 (⇧⌘Z)'} placeBelow={placeTooltipBelow} />
        </button>

        <div className="mx-1.5 h-4 w-px" style={{ background: 'var(--glint-border-strong)' }} />

        <button
          type="button"
          title="识别文字 OCR"
          aria-label="识别文字 OCR"
          onClick={onOcr}
          className="group relative flex h-7 items-center gap-1 rounded-[7px] px-1.5 text-xs font-medium transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.11]"
          style={{ color: 'var(--glint-text)' }}
        >
          <IconOcr />
          <span>OCR</span>
          <TooltipPill label="识别文字 OCR" placeBelow={placeTooltipBelow} />
        </button>
        <button
          type="button"
          title="滚动截图"
          aria-label="滚动截图"
          onClick={onLongshot}
          className="group relative flex h-7 items-center gap-1 rounded-[7px] px-1.5 text-[12px] font-medium transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.11]"
        >
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 6V4a1.5 1.5 0 0 1 1.5-1.5h9A1.5 1.5 0 0 1 15 4v2M3 12v2a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 15 14v-2M9 5.5v7m-3-3 3 3 3-3" />
          </svg>
          <span>滚动截图</span>
          <TooltipPill label="滚动长截图" placeBelow={placeTooltipBelow} />
        </button>
        <button
          type="button"
          title="带壳美化"
          aria-label="带壳美化"
          onClick={onBeautify}
          className="group relative flex h-7 w-7 items-center justify-center rounded-[7px] transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.11]"
          style={{ color: 'var(--glint-text)' }}
        >
          <IconBeautify />
          <TooltipPill label="带壳美化" placeBelow={placeTooltipBelow} />
        </button>
        <button
          type="button"
          title="贴图置顶"
          aria-label="贴图置顶"
          onClick={onPin}
          className="group relative flex h-7 w-7 items-center justify-center rounded-[7px] transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.11]"
          style={{ color: 'var(--glint-text)' }}
        >
          <IconPin />
          <TooltipPill label="贴图置顶" placeBelow={placeTooltipBelow} />
        </button>
        <button
          type="button"
          title="保存 PNG"
          aria-label="保存 PNG"
          onClick={onSave}
          className="group relative flex h-7 w-7 items-center justify-center rounded-[7px] transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.11]"
          style={{ color: 'var(--glint-text)' }}
        >
          <IconSave />
          <TooltipPill label="保存 PNG" placeBelow={placeTooltipBelow} />
        </button>

        <button
          type="button"
          title="取消 (Esc)"
          aria-label="取消 (Esc)"
          onClick={onCancel}
          className="group relative flex h-7 w-7 items-center justify-center rounded-[7px] transition-colors hover:bg-black/[0.06] dark:hover:bg-white/[0.11]"
          style={{ color: 'var(--glint-danger)' }}
        >
          <IconCancel />
          <TooltipPill label="取消 (Esc)" placeBelow={placeTooltipBelow} />
        </button>
        <button
          type="button"
          title="复制到剪贴板 (Enter)"
          aria-label="复制到剪贴板 (Enter)"
          onClick={onCopy}
          className="hig-btn-primary group relative ml-0.5 flex h-7 items-center gap-1 rounded-[7px] px-2.5 text-xs font-medium text-white"
        >
          <IconCheck />
          <span>复制</span>
          <TooltipPill label="复制到剪贴板 (Enter)" placeBelow={placeTooltipBelow} />
        </button>
      </div>

      {activeTool !== 'select' && (
        <div
          className="flex items-center justify-between border-t pt-1.5"
          style={{ borderColor: 'var(--glint-border)' }}
        >
          <div className="flex items-center gap-1.5">
            {ANNOTATION_COLORS.map((swatch) => (
              <button
                key={swatch}
                type="button"
                aria-label={`Color ${swatch}`}
                onClick={() => onSelectColor(swatch)}
                className="h-4 w-4 rounded-full transition-transform"
                style={{
                  backgroundColor: swatch,
                  outline: color === swatch ? '2px solid var(--glint-accent)' : 'none',
                  outlineOffset: 1.5,
                  transform: color === swatch ? 'scale(1.12)' : 'scale(1)',
                }}
              />
            ))}
          </div>
          <div className="flex items-center gap-1">
            {STROKE_WIDTHS.map((w) => {
              const fontSize = fontSizeForStrokeWidth(w);
              const sizeLabel =
                activeTool === 'text' ? `字号 ${fontSize}px` : `线条粗细 ${w}px`;
              return (
                <button
                  key={w}
                  type="button"
                  title={sizeLabel}
                  aria-label={sizeLabel}
                  onClick={() => onSelectStrokeWidth(w)}
                  className="flex h-6 w-6 items-center justify-center rounded-md transition-colors"
                  style={{
                    background: strokeWidth === w ? 'var(--glint-accent-soft)' : 'transparent',
                    color: strokeWidth === w ? 'var(--glint-accent)' : 'var(--glint-text)',
                  }}
                >
                  <span
                    className="block rounded-full"
                    style={{
                      width: w + 3,
                      height: w + 3,
                      background: strokeWidth === w ? 'var(--glint-accent)' : 'var(--glint-text)',
                    }}
                  />
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
