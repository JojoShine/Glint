import { useEffect, useRef } from 'react';

export interface PixelLoupeProps {
  sourceCanvas: HTMLCanvasElement | null;
  cursorX: number;
  cursorY: number;
  scaleFactor: number;
  hexColor: string;
  rgbLabel: string;
  copiedHex: boolean;
}

export function PixelLoupe({
  sourceCanvas,
  cursorX,
  cursorY,
  scaleFactor,
  hexColor,
  rgbLabel,
  copiedHex,
}: PixelLoupeProps) {
  const previewRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const out = previewRef.current;
    if (!out || !sourceCanvas) return;
    const ctx = out.getContext('2d');
    if (!ctx) return;

    const sampleSize = 11;
    const half = Math.floor(sampleSize / 2);
    const sx = Math.round(cursorX * scaleFactor) - half;
    const sy = Math.round(cursorY * scaleFactor) - half;

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, out.width, out.height);
    ctx.drawImage(
      sourceCanvas,
      sx,
      sy,
      sampleSize,
      sampleSize,
      0,
      0,
      out.width,
      out.height,
    );

    const cell = out.width / sampleSize;
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 0.5;
    for (let i = 1; i < sampleSize; i++) {
      ctx.beginPath();
      ctx.moveTo(i * cell, 0);
      ctx.lineTo(i * cell, out.height);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i * cell);
      ctx.lineTo(out.width, i * cell);
      ctx.stroke();
    }

    // Center pixel crosshair highlight
    ctx.strokeStyle = '#0A84FF';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(half * cell, half * cell, cell, cell);
  }, [sourceCanvas, cursorX, cursorY, scaleFactor]);

  const flipLeft = cursorX > window.innerWidth - 170;
  const flipTop = cursorY > window.innerHeight - 190;
  const left = flipLeft ? cursorX - 156 : cursorX + 18;
  const top = flipTop ? cursorY - 174 : cursorY + 18;

  return (
    <div
      className="hig-glass pointer-events-none fixed z-50 overflow-hidden rounded-xl"
      style={{ left, top, width: 138 }}
    >
      <canvas ref={previewRef} width={138} height={99} className="block w-full" />
      <div className="space-y-0.5 px-2.5 py-2 text-[11px] tabular-nums">
        <div className="flex items-center justify-between">
          <span style={{ color: 'var(--glint-text-secondary)' }}>
            {Math.round(cursorX)}, {Math.round(cursorY)}
          </span>
          <span
            className="inline-block h-3 w-3 rounded-sm border"
            style={{ backgroundColor: hexColor, borderColor: 'var(--glint-border-strong)' }}
          />
        </div>
        <div className="flex items-center justify-between font-mono font-medium">
          <span>{hexColor}</span>
          <span style={{ color: 'var(--glint-accent)' }}>{copiedHex ? '已复制' : 'C 取色'}</span>
        </div>
        <div className="truncate font-mono text-[10px]" style={{ color: 'var(--glint-text-tertiary)' }}>
          {rgbLabel}
        </div>
      </div>
    </div>
  );
}
