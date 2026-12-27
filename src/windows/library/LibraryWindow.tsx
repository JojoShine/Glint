import { isWindows } from '../../lib/tauri-bridge';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import {
  Copy,
  FolderOpen,
  Image as ImageIcon,
  Pin,
  ScanText,
  Search,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { invokeCommand, isTauriRuntime } from '../../lib/tauri-bridge';
import {
  ClipboardEntryDto,
  filterClipboardEntries,
  filterPinItems,
  PinItemDto,
} from './library-filter';

type TabKind = 'pins' | 'clipboard';

export function LibraryWindow() {
  const [tab, setTab] = useState<TabKind>('pins');
  const [query, setQuery] = useState('');
  const [pins, setPins] = useState<PinItemDto[]>([]);
  const [clipboard, setClipboard] = useState<ClipboardEntryDto[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 1800);
  };

  const refresh = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const [pinList, clipList] = await Promise.all([
      invokeCommand<PinItemDto[]>('list_pin_library', { query: null }),
      invokeCommand<ClipboardEntryDto[]>('list_clipboard_history', { query: null }),
    ]);
    setPins(pinList);
    setClipboard(clipList);
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);

  const visiblePins = useMemo(() => filterPinItems(pins, query), [pins, query]);
  const visibleClipboard = useMemo(
    () => filterClipboardEntries(clipboard, query),
    [clipboard, query],
  );

  return (
    <div className="hig-window flex h-full w-full flex-col">
      {/* Top Apple HIG segmented bar + search */}
      <header
        className="flex flex-wrap items-center justify-between gap-3 border-b px-4 pb-3 pt-9"
        style={{ borderColor: 'var(--glint-border)' }}
        data-tauri-drag-region
      >
        <div
          className="inline-flex rounded-lg p-0.5"
          style={{ background: 'var(--glint-surface-hover)' }}
        >
          {(
            [
              ['pins', `贴图库 (${pins.length})`],
              ['clipboard', `剪贴板 (${clipboard.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className="rounded-md px-3 py-1 text-xs font-medium transition-all"
              style={{
                background: tab === id ? 'var(--glint-surface-elevated)' : 'transparent',
                color: tab === id ? 'var(--glint-text)' : 'var(--glint-text-secondary)',
                boxShadow: tab === id ? 'var(--glint-shadow-sm)' : 'none',
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-1 items-center justify-end gap-2">
          <div
            className="flex w-56 items-center gap-1.5 rounded-lg border px-2.5 py-1"
            style={{
              background: 'var(--glint-surface)',
              borderColor: 'var(--glint-border)',
            }}
          >
            <Search size={13} style={{ color: 'var(--glint-text-tertiary)' }} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tab === 'pins' ? '搜索贴图备注或日期...' : '搜索剪贴板文本或来源...'}
              className="w-full bg-transparent text-xs outline-none"
              style={{ color: 'var(--glint-text)' }}
            />
          </div>
          {tab === 'clipboard' && clipboard.length > 0 && (
            <button
              type="button"
              className="hig-btn hig-btn-danger"
              onClick={async () => {
                await invokeCommand('clear_clipboard_history');
                await refresh();
                showToast('已清空剪贴板历史');
              }}
            >
              <Trash2 size={13} />
              <span>清空</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto p-4">
        {tab === 'pins' ? (
          visiblePins.length === 0 ? (
            <div
              className="flex h-full flex-col items-center justify-center gap-2 text-center"
              style={{ color: 'var(--glint-text-secondary)' }}
            >
              <Pin size={26} strokeWidth={1.5} />
              <p className="text-sm font-medium">暂无贴图记录</p>
              <p className="text-xs" style={{ color: 'var(--glint-text-tertiary)' }}>
                按 <span className="hig-kbd">{isWindows ? 'Alt+A' : '⌥A'}</span> 截图后点击贴图，或按{' '}
                <span className="hig-kbd">{isWindows ? 'Alt+S' : '⌥S'}</span> 从剪贴板贴图
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {visiblePins.map((pin) => (
                <div key={pin.id} className="hig-card flex flex-col overflow-hidden">
                  <div
                    className="flex h-32 items-center justify-center overflow-hidden p-2"
                    style={{ background: 'var(--glint-surface-hover)' }}
                  >
                    <img
                      src={isTauriRuntime() ? convertFileSrc(pin.filePath) : pin.filePath}
                      alt={pin.note || 'Pin preview'}
                      className="max-h-full max-w-full rounded object-contain"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5 p-2.5">
                    <div className="flex items-center justify-between text-[11px] tabular-nums">
                      <span className="truncate font-medium">
                        {pin.note || `${pin.width} × ${pin.height}`}
                      </span>
                      <span style={{ color: 'var(--glint-text-tertiary)' }}>
                        {pin.width}×{pin.height}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-1 pt-1">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          title="重新贴图置顶"
                          className="hig-btn px-2 py-1 text-[11px]"
                          onClick={async () => {
                            await invokeCommand('reopen_pin_window', { pinId: pin.id });
                            showToast('已重新贴图');
                          }}
                        >
                          <Pin size={12} />
                        </button>
                        <button
                          type="button"
                          title="复制图片"
                          className="hig-btn px-2 py-1 text-[11px]"
                          onClick={async () => {
                            await invokeCommand('copy_pin_image', { pinId: pin.id });
                            showToast('已复制到剪贴板');
                          }}
                        >
                          <Copy size={12} />
                        </button>
                        <button
                          type="button"
                          title="识别文字 OCR"
                          className="hig-btn px-2 py-1 text-[11px]"
                          onClick={async () => {
                            await invokeCommand('ocr_pin_item', { pinId: pin.id });
                          }}
                        >
                          <ScanText size={12} />
                        </button>
                        <button
                          type="button"
                          title={isWindows ? "在资源管理器中显示" : "在访达中显示"}
                          className="hig-btn px-2 py-1 text-[11px]"
                          onClick={async () => {
                            await invokeCommand('reveal_pin_file', { pinId: pin.id });
                          }}
                        >
                          <FolderOpen size={12} />
                        </button>
                      </div>
                      <button
                        type="button"
                        title="删除贴图"
                        className="hig-btn hig-btn-danger px-2 py-1 text-[11px]"
                        onClick={async () => {
                          await invokeCommand('delete_pin_item', { pinId: pin.id });
                          await refresh();
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )
        ) : (
          <div className="space-y-2.5">
            <div
              className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs"
              style={{
                background: 'var(--glint-accent-soft)',
                color: 'var(--glint-text)',
              }}
            >
              <ShieldCheck size={15} style={{ color: 'var(--glint-accent)' }} />
              <span>
                {isWindows
                  ? '历史记录仅保存在本机，自动过滤常用密码管理器和标记为敏感的内容。可在「偏好设置 → 托盘与剪贴板」管理。'
                  : '隐私保护已开启：自动过滤 Lockora / 1Password / Bitwarden / 钥匙串及系统加密剪贴板项，仅保存在本机。'}
              </span>
            </div>

            {visibleClipboard.length === 0 ? (
              <div
                className="py-16 text-center text-xs"
                style={{ color: 'var(--glint-text-secondary)' }}
              >
                暂无剪贴板历史记录
              </div>
            ) : (
              visibleClipboard.map((entry) => (
                <div
                  key={entry.id}
                  className="hig-card flex items-start justify-between gap-3 p-3"
                >
                  <div className="min-w-0 flex-1">
                    {entry.content.kind === 'text' ? (
                      <p className="line-clamp-3 break-all font-mono text-xs">
                        {entry.content.text}
                      </p>
                    ) : (
                      <div className="flex items-center gap-2.5">
                        <img
                          src={
                            isTauriRuntime()
                              ? convertFileSrc(entry.content.imagePath)
                              : entry.content.imagePath
                          }
                          alt="Clipboard snapshot"
                          className="h-14 w-20 rounded border object-cover"
                          style={{ borderColor: 'var(--glint-border)' }}
                        />
                        <div className="text-xs">
                          <div className="flex items-center gap-1 font-medium">
                            <ImageIcon size={13} />
                            <span>图片剪贴项</span>
                          </div>
                          <div
                            className="tabular-nums text-[11px]"
                            style={{ color: 'var(--glint-text-tertiary)' }}
                          >
                            {entry.content.width} × {entry.content.height}
                          </div>
                        </div>
                      </div>
                    )}
                    <div
                      className="mt-1.5 flex items-center gap-2 text-[10.5px]"
                      style={{ color: 'var(--glint-text-tertiary)' }}
                    >
                      <span>{entry.sourceBundle ?? '系统剪贴板'}</span>
                      <span>·</span>
                      <span>{entry.createdAt.slice(0, 19).replace('T', ' ')}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      className="hig-btn px-2.5 py-1 text-xs"
                      onClick={async () => {
                        await invokeCommand('copy_clipboard_item', { entryId: entry.id });
                        showToast('已复制回剪贴板');
                      }}
                    >
                      <Copy size={12} />
                      <span>复制</span>
                    </button>
                    {entry.content.kind === 'image' && (
                      <button
                        type="button"
                        className="hig-btn px-2.5 py-1 text-xs"
                        onClick={async () => {
                          await invokeCommand('pin_from_clipboard_item', { entryId: entry.id });
                          showToast('已创建悬浮贴图');
                        }}
                      >
                        <Pin size={12} />
                        <span>贴图</span>
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </main>

      {toast && (
        <div className="hig-glass fixed bottom-4 left-1/2 -translate-x-1/2 rounded-full px-3.5 py-1.5 text-xs font-medium">
          {toast}
        </div>
      )}
    </div>
  );
}
