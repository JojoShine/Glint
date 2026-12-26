import { useState } from 'react';
import { formatKeyEventToShortcut, formatShortcutDisplay } from '../lib/shortcut-format';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      className="hig-segments inline-flex rounded-lg p-0.5"
      style={{
        background: 'var(--glint-surface-hover)',
        border: '0.5px solid var(--glint-border)',
      }}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            aria-pressed={active}
            type="button"
            onClick={() => onChange(opt.value)}
            className="rounded-md px-3 py-1 text-xs font-medium transition-all"
            style={{
              background: active ? 'var(--glint-surface-elevated)' : 'transparent',
              color: active ? 'var(--glint-text)' : 'var(--glint-text-secondary)',
              boxShadow: active ? 'var(--glint-shadow-sm)' : 'none',
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function ToggleRow({
  title,
  description,
  checked,
  onChange,
}: {
  title: string;
  description?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <div className="min-w-0">
        <div className="text-[13px] font-medium">{title}</div>
        {description && (
          <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--glint-text-secondary)' }}>
            {description}
          </div>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-label={title}
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className="relative h-[22px] w-[38px] shrink-0 rounded-full transition-colors"
        style={{
          background: checked ? 'var(--glint-accent)' : 'var(--glint-border-strong)',
        }}
      >
        <span
          className="absolute top-[2px] block h-[18px] w-[18px] rounded-full bg-white shadow transition-transform"
          style={{
            left: 2,
            transform: checked ? 'translateX(16px)' : 'translateX(0)',
          }}
        />
      </button>
    </div>
  );
}

export function SliderRow({
  title,
  value,
  min,
  max,
  step = 1,
  unit = '',
  onChange,
}: {
  title: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (next: number) => void;
}) {
  return (
    <div className="space-y-1.5 py-1.5">
      <div className="flex items-center justify-between text-xs">
        <span style={{ color: 'var(--glint-text-secondary)' }}>{title}</span>
        <span className="font-mono font-medium tabular-nums">
          {value}
          {unit}
        </span>
      </div>
      <input
        type="range"
        aria-label={title}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[var(--glint-accent)]"
      />
    </div>
  );
}

export { formatShortcutDisplay };

export function ShortcutRecorder({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
}) {
  const [recording, setRecording] = useState(false);

  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <span className="text-[13px]">{label}</span>
      <button
        type="button"
        aria-label={`${label}，${recording ? '按下快捷键' : formatShortcutDisplay(value)}`}
        onClick={() => setRecording((r) => !r)}
        onBlur={() => setRecording(false)}
        onKeyDown={(e) => {
          if (!recording) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Escape') {
            setRecording(false);
            return;
          }
          const formatted = formatKeyEventToShortcut(e);
          if (formatted) {
            onChange(formatted);
            setRecording(false);
          }
        }}
        className="hig-btn min-w-[96px] font-mono text-xs"
        style={{
          borderColor: recording ? 'var(--glint-accent)' : 'var(--glint-border-strong)',
          background: recording ? 'var(--glint-accent-soft)' : 'var(--glint-surface-elevated)',
          color: recording ? 'var(--glint-accent)' : 'var(--glint-text)',
        }}
      >
        {recording ? '按下快捷键...' : formatShortcutDisplay(value)}
      </button>
    </div>
  );
}
