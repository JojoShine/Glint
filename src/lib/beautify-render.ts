export interface BeautifyPreset {
  id: string;
  name: string;
  stops: [string, string];
  angleDeg: number;
}

export interface BeautifyConfig {
  presetId: string;
  padding: number;
  borderRadius: number;
  shadowStrength: number;
  showWindowShell: boolean;
  scale: 1 | 2;
}

export interface BeautifyLayout {
  totalWidth: number;
  totalHeight: number;
  exportWidth: number;
  exportHeight: number;
  titlebarHeight: number;
  frameX: number;
  frameY: number;
  frameWidth: number;
  frameHeight: number;
}

export const MACOS_TITLEBAR_HEIGHT = 36;

export const BEAUTIFY_PRESETS: readonly BeautifyPreset[] = [
  { id: 'sky', name: '晴空蓝', stops: ['#DCEEFF', '#9EC5FE'], angleDeg: 135 },
  { id: 'sequoia', name: '杉林暮光', stops: ['#2F3E4E', '#5E7C94'], angleDeg: 140 },
  { id: 'graphite', name: '深空灰', stops: ['#2B2D31', '#18191C'], angleDeg: 150 },
  { id: 'silver', name: '雅致银', stops: ['#F2F3F5', '#D7DBE2'], angleDeg: 135 },
  { id: 'sunrise', name: '晨曦暖杏', stops: ['#FFE2C8', '#F6B8C5'], angleDeg: 130 },
  { id: 'mint', name: '清露薄荷', stops: ['#D7F3EB', '#9BD3D0'], angleDeg: 135 },
];

export function computeBeautifyLayout(
  imgW: number,
  imgH: number,
  cfg: BeautifyConfig,
): BeautifyLayout {
  const safeW = Math.max(1, Math.round(imgW));
  const safeH = Math.max(1, Math.round(imgH));
  const pad = Math.max(0, Math.round(cfg.padding));
  const titlebarHeight = cfg.showWindowShell ? MACOS_TITLEBAR_HEIGHT : 0;

  const frameWidth = safeW;
  const frameHeight = safeH + titlebarHeight;
  const totalWidth = frameWidth + pad * 2;
  const totalHeight = frameHeight + pad * 2;
  const scale = cfg.scale === 2 ? 2 : 1;

  return {
    totalWidth,
    totalHeight,
    exportWidth: totalWidth * scale,
    exportHeight: totalHeight * scale,
    titlebarHeight,
    frameX: pad,
    frameY: pad,
    frameWidth,
    frameHeight,
  };
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function renderBeautifyCanvas(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | HTMLCanvasElement,
  imgW: number,
  imgH: number,
  cfg: BeautifyConfig,
): BeautifyLayout {
  const layout = computeBeautifyLayout(imgW, imgH, cfg);
  const scale = cfg.scale === 2 ? 2 : 1;

  ctx.canvas.width = layout.exportWidth;
  ctx.canvas.height = layout.exportHeight;
  ctx.save();
  ctx.scale(scale, scale);

  const preset =
    BEAUTIFY_PRESETS.find((p) => p.id === cfg.presetId) ?? BEAUTIFY_PRESETS[0];

  // Linear gradient background along angleDeg
  const rad = ((preset.angleDeg - 90) * Math.PI) / 180;
  const cx = layout.totalWidth / 2;
  const cy = layout.totalHeight / 2;
  const halfDiag = Math.hypot(layout.totalWidth, layout.totalHeight) / 2;
  const grad = ctx.createLinearGradient(
    cx - Math.cos(rad) * halfDiag,
    cy - Math.sin(rad) * halfDiag,
    cx + Math.cos(rad) * halfDiag,
    cy + Math.sin(rad) * halfDiag,
  );
  grad.addColorStop(0, preset.stops[0]);
  grad.addColorStop(1, preset.stops[1]);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, layout.totalWidth, layout.totalHeight);

  // Soft Apple-style ambient drop shadow behind the frame
  ctx.save();
  const strength = Math.max(0, Math.min(1, cfg.shadowStrength));
  ctx.shadowColor = `rgba(0, 0, 0, ${(0.12 + strength * 0.34).toFixed(3)})`;
  ctx.shadowBlur = 12 + strength * 44;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 6 + strength * 18;
  ctx.fillStyle = '#ffffff';
  traceRoundedRect(
    ctx,
    layout.frameX,
    layout.frameY,
    layout.frameWidth,
    layout.frameHeight,
    cfg.borderRadius,
  );
  ctx.fill();
  ctx.restore();

  // Clip content inside rounded frame
  ctx.save();
  traceRoundedRect(
    ctx,
    layout.frameX,
    layout.frameY,
    layout.frameWidth,
    layout.frameHeight,
    cfg.borderRadius,
  );
  ctx.clip();

  if (cfg.showWindowShell) {
    // macOS Sequoia frosted light/neutral window titlebar with traffic lights
    ctx.fillStyle = '#ECECED';
    ctx.fillRect(layout.frameX, layout.frameY, layout.frameWidth, layout.titlebarHeight);

    ctx.fillStyle = 'rgba(0, 0, 0, 0.08)';
    ctx.fillRect(
      layout.frameX,
      layout.frameY + layout.titlebarHeight - 1,
      layout.frameWidth,
      1,
    );

    const dots = ['#FF5F57', '#FEBC2E', '#28C840'];
    const dotY = layout.frameY + layout.titlebarHeight / 2;
    dots.forEach((dotColor, i) => {
      ctx.beginPath();
      ctx.arc(layout.frameX + 18 + i * 20, dotY, 6, 0, Math.PI * 2);
      ctx.fillStyle = dotColor;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.12)';
      ctx.lineWidth = 0.5;
      ctx.stroke();
    });
  }

  ctx.drawImage(
    img,
    layout.frameX,
    layout.frameY + layout.titlebarHeight,
    imgW,
    imgH,
  );
  ctx.restore();

  // Crisp 0.5px inner rim highlight
  ctx.save();
  traceRoundedRect(
    ctx,
    layout.frameX,
    layout.frameY,
    layout.frameWidth,
    layout.frameHeight,
    cfg.borderRadius,
  );
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();

  ctx.restore();
  return layout;
}
