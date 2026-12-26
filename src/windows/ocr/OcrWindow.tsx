import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  Copy,
  ExternalLink,
  QrCode,
  ScanText,
} from 'lucide-react';
import {
  formatBridgeError,
  invokeCommand,
  isTauriRuntime,
  isWindows,
} from '../../lib/tauri-bridge';
import {
  classifyOcrContent,
  isSafeHttpUrl,
  normalizeOcrResult,
  OcrResult,
} from './ocr-helpers';

const engine = isWindows ? 'Windows OCR' : 'Apple Vision';

interface PendingImagePayload {
  id?: number;
  mode: string;
  imagePngBase64: string;
  width: number;
  height: number;
}

export function OcrWindow() {
  const [originalText, setOriginalText] = useState('');
  const [qrCodes, setQrCodes] = useState<string[]>([]);
  const [busyOcr, setBusyOcr] = useState(false);
  const [hasCompletedRun, setHasCompletedRun] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const lastHandledPayloadIdRef = useRef<number | null>(null);
  const activeRunSeqRef = useRef(0);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flash = useCallback((msg: string) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToast(msg);
    toastTimerRef.current = setTimeout(() => setToast(null), 1600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const runPendingPipeline = useCallback(
    async (force = false) => {
      if (!isTauriRuntime()) return;
      let pending: PendingImagePayload | null = null;
      try {
        pending = await invokeCommand<PendingImagePayload | null>('get_pending_image');
      } catch (e) {
        setError(formatBridgeError(e));
        return;
      }
      if (!pending?.imagePngBase64 || pending.mode !== 'ocr') return;
      if (
        !force &&
        typeof pending.id === 'number' &&
        pending.id > 0 &&
        pending.id === lastHandledPayloadIdRef.current
      ) {
        return;
      }
      if (typeof pending.id === 'number' && pending.id > 0) {
        lastHandledPayloadIdRef.current = pending.id;
      }

      const runSeq = ++activeRunSeqRef.current;
      setBusyOcr(true);
      setHasCompletedRun(false);
      setError(null);
      setOriginalText('');
      setQrCodes([]);

      try {
        const rawOcr = await invokeCommand<OcrResult>('run_ocr', {
          imagePngBase64: pending.imagePngBase64,
        });
        if (runSeq !== activeRunSeqRef.current) return;
        const normalized = normalizeOcrResult(rawOcr);
        setOriginalText(normalized.text);
        setQrCodes(normalized.qrCodes);
        setHasCompletedRun(true);
      } catch (e) {
        if (runSeq !== activeRunSeqRef.current) return;
        setError(formatBridgeError(e));
      } finally {
        if (runSeq === activeRunSeqRef.current) {
          setBusyOcr(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    runPendingPipeline(false);
    if (!isTauriRuntime()) return;
    const unlisten = listen('glint://pending-image-updated', () => {
      runPendingPipeline(false);
    });
    return () => {
      unlisten.then((u) => u());
    };
  }, [runPendingPipeline]);

  const copyText = async (text: string, label: string) => {
    if (!text.trim()) return;
    try {
      if (isTauriRuntime()) {
        await invokeCommand('copy_text_to_clipboard', { text });
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
      }
      flash(`已复制${label}`);
    } catch (e) {
      setError(formatBridgeError(e));
    }
  };

  const openQrLink = async (url: string) => {
    if (!isSafeHttpUrl(url)) return;
    try {
      if (isTauriRuntime()) {
        await invokeCommand('open_external_url', { url });
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
      flash('已在浏览器中打开链接');
    } catch (e) {
      setError(formatBridgeError(e));
    }
  };

  const contentKind = classifyOcrContent({
    text: originalText,
    lines: [],
    qrCodes,
  });
  const isQrOnly = hasCompletedRun && contentKind === 'qr-only';

  return (
    <div className="hig-window flex h-full w-full flex-col px-4 pb-4 pt-9">
      <header className="mb-3 flex items-center justify-between gap-2" data-tauri-drag-region>
        <div className="flex items-center gap-2">
          {isQrOnly ? (
            <QrCode size={16} style={{ color: 'var(--glint-accent)' }} />
          ) : (
            <ScanText size={16} style={{ color: 'var(--glint-accent)' }} />
          )}
          <span className="text-sm font-semibold">
            {isQrOnly ? '二维码识别' : `${engine} 离线识别`}
          </span>
        </div>
      </header>

      {error && (
        <div
          className="mb-3 rounded-lg px-3 py-2 text-xs leading-relaxed"
          style={{
            background: 'rgba(255, 59, 48, 0.14)',
            color: 'var(--glint-danger)',
          }}
        >
          {error}
        </div>
      )}

      {/* Apple HIG QR / Barcode Card Section */}
      {qrCodes.length > 0 && (
        <section
          className="hig-card mb-3 flex flex-col gap-2 p-3"
          aria-label="二维码识别结果"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <QrCode size={13} style={{ color: 'var(--glint-accent)' }} />
              <span
                className="text-xs font-semibold"
                style={{ color: 'var(--glint-text)' }}
              >
                识别到二维码
              </span>
              <span
                className="rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums"
                style={{
                  background: 'var(--glint-accent-soft)',
                  color: 'var(--glint-accent)',
                }}
              >
                {qrCodes.length}
              </span>
            </div>
          </div>

          <div className="flex max-h-36 flex-col gap-1.5 overflow-y-auto">
            {qrCodes.map((code, idx) => {
              const isLink = isSafeHttpUrl(code);
              return (
                <div
                  key={`${idx}-${code}`}
                  className="flex items-start justify-between gap-2.5 rounded-lg px-2.5 py-2"
                  style={{
                    background: 'var(--glint-surface-hover)',
                    border: '0.5px solid var(--glint-border)',
                  }}
                >
                  <div
                    className="min-w-0 flex-1 break-all font-mono text-[12px] leading-relaxed select-text"
                    style={{ color: 'var(--glint-text)', userSelect: 'text' }}
                  >
                    {code}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      className="hig-btn py-0.5 text-[11px]"
                      onClick={() => copyText(code, '二维码内容')}
                    >
                      <Copy size={11} />
                      <span>复制</span>
                    </button>
                    {isLink && (
                      <button
                        type="button"
                        className="hig-btn hig-btn-primary py-0.5 text-[11px]"
                        onClick={() => openQrLink(code)}
                      >
                        <ExternalLink size={11} />
                        <span>打开链接</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section className="hig-card flex flex-1 flex-col overflow-hidden p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-medium" style={{ color: 'var(--glint-text-secondary)' }}>
            识别结果 {busyOcr ? '（识别中...）' : ''}
          </span>
          <button
            type="button"
            className="hig-btn py-0.5 text-[11px]"
            disabled={!originalText.trim()}
            onClick={() => copyText(originalText, '文字')}
          >
            <Copy size={11} /> 复制文字
          </button>
        </div>
        <textarea
          value={originalText}
          onChange={(e) => setOriginalText(e.target.value)}
          placeholder={
            busyOcr
              ? `正在通过 ${engine} 离线识别文字与二维码...`
              : isQrOnly
                ? '此截图仅包含二维码（已在上方展示），未检测到额外普通文字。'
                : hasCompletedRun && contentKind === 'empty'
                  ? '未在所选区域识别到文字或二维码。'
                  : `框选区域后将自动通过 ${engine} 离线识别文字与二维码...`
          }
          className="flex-1 resize-none bg-transparent text-[13px] leading-relaxed outline-none select-text"
          style={{ color: 'var(--glint-text)', userSelect: 'text' }}
        />
      </section>

      {toast && (
        <div className="hig-glass fixed bottom-4 left-1/2 -translate-x-1/2 rounded-full px-3.5 py-1.5 text-xs font-medium">
          {toast}
        </div>
      )}
    </div>
  );
}
