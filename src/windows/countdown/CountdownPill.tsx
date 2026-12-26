import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Timer, X } from 'lucide-react';
import { invokeCommand, isTauriRuntime } from '../../lib/tauri-bridge';

const DELAY_PRESETS = [3, 5, 10] as const;

export function CountdownPill() {
  const [selectedDelay, setSelectedDelay] = useState<number>(3);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [status, setStatus] = useState<string>('选择延时后自动全屏截图');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    invokeCommand<{ defaultDelaySeconds?: number }>('get_settings')
      .then((cfg) => {
        if (cfg?.defaultDelaySeconds && DELAY_PRESETS.includes(cfg.defaultDelaySeconds as 3 | 5 | 10)) {
          setSelectedDelay(cfg.defaultDelaySeconds);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (remaining === null) return;
    if (remaining <= 0) {
      (async () => {
        setStatus('正在捕获...');
        if (isTauriRuntime()) {
          const win = getCurrentWindow();
          try {
            await win.hide();
            await invokeCommand('capture_delayed_fullscreen', { delaySeconds: 0 });
            await win.close();
          } catch (e) {
            setRemaining(null);
            setErrorMsg(String(e));
            await win.show();
          }
        }
      })();
      return;
    }
    const timer = setTimeout(() => setRemaining((r) => (r !== null ? r - 1 : null)), 1000);
    return () => clearTimeout(timer);
  }, [remaining]);

  return (
    <div className="flex h-full w-full items-center justify-center bg-transparent p-2">
      <div className="hig-glass flex items-center gap-3 rounded-full px-4 py-2.5" data-tauri-drag-region>
        <Timer size={16} style={{ color: 'var(--glint-accent)' }} />
        {errorMsg ? (
          <span className="max-w-[200px] truncate text-xs font-medium" style={{ color: 'var(--glint-danger)' }}>
            {errorMsg}
          </span>
        ) : remaining === null ? (
          <>
            <div className="flex items-center gap-1">
              {DELAY_PRESETS.map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => setSelectedDelay(sec)}
                  className="rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums"
                  style={{
                    background:
                      selectedDelay === sec ? 'var(--glint-accent)' : 'var(--glint-surface-hover)',
                    color: selectedDelay === sec ? '#ffffff' : 'var(--glint-text)',
                  }}
                >
                  {sec}s
                </button>
              ))}
            </div>
            <button
              type="button"
              className="hig-btn hig-btn-primary rounded-full px-3 py-1 text-xs"
              onClick={() => {
                setErrorMsg(null);
                setRemaining(selectedDelay);
              }}
            >
              开始
            </button>
          </>
        ) : (
          <span className="min-w-[120px] text-center text-sm font-semibold tabular-nums">
            {remaining > 0 ? `${remaining} 秒后全屏截图` : status}
          </span>
        )}
        <button
          type="button"
          aria-label="取消延时截图"
          onClick={async () => {
            setRemaining(null);
            if (isTauriRuntime()) await getCurrentWindow().close();
          }}
          className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-black/10 dark:hover:bg-white/10"
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
}
