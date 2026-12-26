import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Copy, Download, ImagePlus } from 'lucide-react';
import { SegmentedControl, SliderRow, ToggleRow } from '../../components/AppleControls';
import {
  BEAUTIFY_PRESETS,
  BeautifyConfig,
  renderBeautifyCanvas,
} from '../../lib/beautify-render';
import { invokeCommand, isTauriRuntime, isWindows } from '../../lib/tauri-bridge';

interface PendingImagePayload {
  mode: string;
  imagePngBase64: string;
  width: number;
  height: number;
}

export function BeautifyWindow() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [sourceImg, setSourceImg] = useState<HTMLImageElement | null>(null);
  const [imgDims, setImgDims] = useState({ w: 800, h: 500 });
  const [config, setConfig] = useState<BeautifyConfig>({
    presetId: 'sky',
    padding: 56,
    borderRadius: 14,
    shadowStrength: 0.65,
    showWindowShell: true,
    scale: 2,
  });
  const [toast, setToast] = useState<string | null>(null);

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 1800);
  };

  const loadImageFromBase64 = useCallback((b64: string, logicalW?: number, logicalH?: number) => {
    const img = new Image();
    img.onload = () => {
      const dpr = window.devicePixelRatio || 1;
      const w =
        logicalW && logicalW > 0
          ? logicalW
          : Math.max(1, Math.round(img.naturalWidth / dpr));
      const h =
        logicalH && logicalH > 0
          ? logicalH
          : Math.max(1, Math.round(img.naturalHeight / dpr));
      setImgDims({ w, h });
      setSourceImg(img);
    };
    img.src = b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`;
  }, []);

  const loadPending = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const pending = await invokeCommand<PendingImagePayload | null>('get_pending_image');
    if (pending?.imagePngBase64) {
      loadImageFromBase64(pending.imagePngBase64, pending.width, pending.height);
    }
  }, [loadImageFromBase64]);

  useEffect(() => {
    loadPending();
    if (!isTauriRuntime()) return;
    const unlistenPromise = listen('glint://pending-image-updated', () => {
      loadPending();
    });
    return () => {
      unlistenPromise.then((u) => u());
    };
  }, [loadPending]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !sourceImg) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    renderBeautifyCanvas(ctx, sourceImg, imgDims.w, imgDims.h, config);
  }, [sourceImg, imgDims, config]);

  const exportPng = async (dest: 'copy' | 'save') => {
    const canvas = canvasRef.current;
    if (!canvas || !sourceImg) return;
    const dataUrl = canvas.toDataURL('image/png');
    if (!isTauriRuntime()) return;
    if (dest === 'copy') {
      await invokeCommand('copy_image_to_clipboard', { imagePngBase64: dataUrl });
      flash(`已复制 @${config.scale}x PNG 到剪贴板`);
    } else {
      const saved = await invokeCommand<string>('save_captured_image', {
        imagePngBase64: dataUrl,
        prefix: 'glint-beautify',
      });
      flash(`已保存：${saved.split('/').pop()}`);
    }
  };

  return (
    <div className="hig-window flex h-full w-full overflow-hidden">
      {/* Live Preview Stage */}
      <main
        className="flex flex-1 items-center justify-center overflow-auto p-6"
        style={{ background: 'var(--glint-surface-hover)' }}
      >
        {sourceImg ? (
          <canvas
            ref={canvasRef}
            className="max-h-full max-w-full rounded-lg shadow-lg"
            style={{ objectFit: 'contain' }}
          />
        ) : (
          <div
            className="flex flex-col items-center gap-3 text-center"
            style={{ color: 'var(--glint-text-secondary)' }}
          >
            <ImagePlus size={28} strokeWidth={1.5} />
            <div className="text-sm font-medium">尚未载入截图</div>
            <p className="max-w-xs text-xs" style={{ color: 'var(--glint-text-tertiary)' }}>
              按 <span className="hig-kbd">{isWindows ? 'Alt+R' : '⌥R'}</span> 框选带壳截图，或点击右侧按钮从当前剪贴板导入。
            </p>
          </div>
        )}
      </main>

      {/* Right Apple Inspector Sidebar */}
      <aside
        className="flex w-72 shrink-0 flex-col justify-between border-l px-4 pb-4 pt-9"
        style={{
          background: 'var(--glint-sidebar)',
          borderColor: 'var(--glint-border)',
        }}
        data-tauri-drag-region
      >
        <div className="space-y-4 overflow-y-auto">
          <div>
            <div className="mb-2 text-xs font-semibold" style={{ color: 'var(--glint-text-secondary)' }}>
              背景预设
            </div>
            <div className="grid grid-cols-3 gap-2">
              {BEAUTIFY_PRESETS.map((preset) => {
                const active = config.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setConfig({ ...config, presetId: preset.id })}
                    className="flex flex-col items-center gap-1 rounded-lg p-1.5 text-[11px]"
                    style={{
                      background: active ? 'var(--glint-accent-soft)' : 'var(--glint-surface)',
                      border: active
                        ? '1px solid var(--glint-accent)'
                        : '0.5px solid var(--glint-border)',
                    }}
                  >
                    <span
                      className="block h-7 w-full rounded-md"
                      style={{
                        background: `linear-gradient(${preset.angleDeg}deg, ${preset.stops[0]}, ${preset.stops[1]})`,
                      }}
                    />
                    <span>{preset.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="hig-card space-y-1 px-3 py-2">
            <SliderRow
              title="背景边距"
              value={config.padding}
              min={0}
              max={120}
              step={4}
              unit=" px"
              onChange={(padding) => setConfig({ ...config, padding })}
            />
            <SliderRow
              title="窗口圆角"
              value={config.borderRadius}
              min={0}
              max={28}
              step={2}
              unit=" px"
              onChange={(borderRadius) => setConfig({ ...config, borderRadius })}
            />
            <SliderRow
              title="柔光阴影"
              value={Math.round(config.shadowStrength * 100)}
              min={0}
              max={100}
              step={5}
              unit="%"
              onChange={(pct) => setConfig({ ...config, shadowStrength: pct / 100 })}
            />
            <div className="border-t pt-1" style={{ borderColor: 'var(--glint-border)' }}>
              <ToggleRow
                title="macOS 窗口标题栏外壳"
                checked={config.showWindowShell}
                onChange={(showWindowShell) => setConfig({ ...config, showWindowShell })}
              />
            </div>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: 'var(--glint-text-secondary)' }}>
              导出倍率
            </span>
            <SegmentedControl
              value={String(config.scale)}
              options={[
                { value: '1', label: '@1x' },
                { value: '2', label: '@2x Retina' },
              ]}
              onChange={(v) => setConfig({ ...config, scale: v === '2' ? 2 : 1 })}
            />
          </div>
        </div>

        <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--glint-border)' }}>
          <button
            type="button"
            className="hig-btn w-full"
            onClick={async () => {
              if (!isTauriRuntime()) return;
              try {
                const imported = await invokeCommand<PendingImagePayload>(
                  'import_clipboard_image_for_beautify',
                );
                loadImageFromBase64(imported.imagePngBase64, imported.width, imported.height);
                flash('已从剪贴板导入图片');
              } catch (e) {
                flash(String(e));
              }
            }}
          >
            <ImagePlus size={14} /> 从剪贴板导入
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!sourceImg}
              className="hig-btn flex-1"
              onClick={() => exportPng('save')}
            >
              <Download size={14} /> 保存 PNG
            </button>
            <button
              type="button"
              disabled={!sourceImg}
              className="hig-btn hig-btn-primary flex-1"
              onClick={() => exportPng('copy')}
            >
              <Copy size={14} /> 复制图片
            </button>
          </div>
        </div>
      </aside>

      {toast && (
        <div className="hig-glass fixed bottom-4 left-1/3 -translate-x-1/2 rounded-full px-3.5 py-1.5 text-xs font-medium">
          {toast}
        </div>
      )}
    </div>
  );
}
