import { isWindows } from '../../lib/tauri-bridge';
import React, { useEffect, useMemo, useState } from 'react';
import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window';
import { Copy, Download, Pin, ScanText, Sparkles, X } from 'lucide-react';
import { invokeCommand, isTauriRuntime } from '../../lib/tauri-bridge';
import { clampOpacity, clampZoom, computeCollapsedSize } from './pin-math';

interface PinPayload {
  id: string;
  imagePngBase64: string;
  width: number;
  height: number;
  note: string;
}

export function PinWindow() {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const pinId = params.get('id') ?? '';

  const [payload, setPayload] = useState<PinPayload | null>(null);
  const [zoom, setZoom] = useState(1.0);
  const [opacity, setOpacity] = useState(1.0);
  const [collapsed, setCollapsed] = useState(false);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!isTauriRuntime() || !pinId) return;
      try {
        const res = await invokeCommand<PinPayload>('get_pin_payload', { pinId });
        if (!cancelled) setPayload(res);
      } catch {
        // window will show placeholder if pin missing
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [pinId]);

  const resizeWindow = async (nextZoom: number, isCollapsed: boolean) => {
    if (!isTauriRuntime() || !payload) return;
    const win = getCurrentWindow();
    if (isCollapsed) {
      const size = computeCollapsedSize(payload.width * nextZoom, payload.height * nextZoom);
      await win.setSize(new LogicalSize(size.width, size.height));
    } else {
      const w = Math.max(80, Math.round(payload.width * nextZoom));
      const h = Math.max(60, Math.round(payload.height * nextZoom));
      await win.setSize(new LogicalSize(w, h));
    }
  };

  const handleWheel = async (e: React.WheelEvent) => {
    e.preventDefault();
    if (e.metaKey || e.ctrlKey) {
      const nextOpacity = clampOpacity(opacity + (e.deltaY < 0 ? 0.08 : -0.08));
      setOpacity(nextOpacity);
    } else if (!collapsed) {
      const nextZoom = clampZoom(zoom + (e.deltaY < 0 ? 0.1 : -0.1));
      setZoom(nextZoom);
      await resizeWindow(nextZoom, false);
    }
  };

  const handleDoubleClick = async () => {
    const next = !collapsed;
    setCollapsed(next);
    await resizeWindow(zoom, next);
  };

  const closePin = async () => {
    if (isTauriRuntime()) {
      await getCurrentWindow().close();
    }
  };

  return (
    <div
      className="relative h-full w-full overflow-hidden rounded-[10px]"
      style={{
        opacity,
        border: '0.5px solid var(--glint-border-strong)',
        boxShadow: 'var(--glint-shadow-lg)',
        background: 'var(--glint-surface-elevated)',
      }}
      onWheel={handleWheel}
      onDoubleClick={handleDoubleClick}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuPos({ x: Math.min(e.clientX, window.innerWidth - 150), y: Math.min(e.clientY, window.innerHeight - 170) });
      }}
      onClick={() => setMenuPos(null)}
      onMouseDown={async (e) => {
        if (e.button === 0 && e.detail === 1 && isTauriRuntime()) {
          await getCurrentWindow().startDragging();
        }
      }}
    >
      {collapsed ? (
        <div className="hig-glass flex h-full w-full items-center justify-between px-3 text-xs font-medium">
          <div className="flex items-center gap-1.5 truncate">
            <Pin size={12} style={{ color: 'var(--glint-accent)' }} />
            <span className="truncate">{payload?.note || '悬浮贴图'}</span>
          </div>
          <span className="tabular-nums text-[10.5px]" style={{ color: 'var(--glint-text-tertiary)' }}>
            双击展开
          </span>
        </div>
      ) : payload ? (
        <img
          src={`data:image/png;base64,${payload.imagePngBase64}`}
          alt={payload.note || 'Pinned image'}
          draggable={false}
          className="h-full w-full select-none object-contain"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-xs" style={{ color: 'var(--glint-text-secondary)' }}>
          加载贴图...
        </div>
      )}

      {/* Subtle status badge on hover */}
      {!collapsed && (
        <div
          className="pointer-events-none fixed bottom-2 right-2 rounded-md px-1.5 py-0.5 text-[10px] font-mono tabular-nums opacity-70"
          style={{ background: 'rgba(0,0,0,0.55)', color: '#ffffff' }}
        >
          {Math.round(zoom * 100)}% · {Math.round(opacity * 100)}%
        </div>
      )}

      {menuPos && payload && (
        <div
          className="hig-glass fixed z-50 w-36 rounded-lg p-1 text-xs"
          style={{ left: Math.max(4, menuPos.x), top: Math.max(4, menuPos.y) }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-black/5 dark:hover:bg-white/10"
            onClick={async () => {
              await invokeCommand('copy_pin_image', { pinId: payload.id });
              setMenuPos(null);
            }}
          >
            <Copy size={13} /> 复制图片
          </button>
          {!isWindows && (
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-black/5 dark:hover:bg-white/10"
              onClick={async () => {
                await invokeCommand('ocr_pin_item', { pinId: payload.id });
                setMenuPos(null);
              }}
            >
              <ScanText size={13} /> 识别文字 OCR
            </button>
          )}
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-black/5 dark:hover:bg-white/10"
            onClick={async () => {
              await invokeCommand('beautify_pin_item', { pinId: payload.id });
              setMenuPos(null);
            }}
          >
            <Sparkles size={13} /> 带壳美化
          </button>
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-black/5 dark:hover:bg-white/10"
            onClick={async () => {
              await invokeCommand('save_captured_image', {
                imagePngBase64: payload.imagePngBase64,
                prefix: 'glint-pin',
              });
              setMenuPos(null);
            }}
          >
            <Download size={13} /> 另存 PNG
          </button>
          <div className="my-1 h-px" style={{ background: 'var(--glint-border)' }} />
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left hover:bg-black/5 dark:hover:bg-white/10"
            style={{ color: 'var(--glint-danger)' }}
            onClick={closePin}
          >
            <X size={13} /> 关闭贴图
          </button>
        </div>
      )}
    </div>
  );
}
