export const DEFAULT_APPEARANCE = {
  enabled: true,
  rounded: true,
  radius: 8,
  shadow: true,
  shadowColor: '#000000',
  opacity: 15,
  blur: 16,
  offsetY: 4,
};

export type CaptureAppearance = typeof DEFAULT_APPEARANCE;

export function captureLayout(
  width: number, height: number, cfg: CaptureAppearance, allowShadow = true,
) {
  const radius = cfg.enabled && cfg.rounded ? Math.min(cfg.radius, width / 2, height / 2) : 0;
  const shadow = cfg.enabled && cfg.shadow && allowShadow && cfg.opacity > 0;
  const { blur, offsetY } = cfg;
  // Canvas blur uses a standard deviation of half the blur value.
  const padding = shadow ? Math.ceil(blur * 1.5) + Math.abs(offsetY) : 0;
  const rgb = parseInt(cfg.shadowColor.slice(1), 16);
  const shadowColor = `rgba(${rgb >> 16}, ${(rgb >> 8) & 255}, ${rgb & 255}, ${cfg.opacity / 100})`;
  return { radius, padding, blur, offsetY, shadowColor };
}

export function applyCaptureAppearance(
  source: HTMLCanvasElement,
  cfg: CaptureAppearance,
  allowShadow = true,
  mask?: HTMLImageElement,
): HTMLCanvasElement {
  const { width, height } = source;
  const { radius, padding, blur, offsetY, shadowColor } = captureLayout(width, height, cfg, allowShadow);
  if (!radius && !padding) return source;

  const out = document.createElement('canvas');
  out.width = mask?.naturalWidth ?? width + padding * 2;
  out.height = mask?.naturalHeight ?? height + padding * 2;
  const ctx = out.getContext('2d');
  if (!ctx) return source;

  if (mask) {
    // Only the shape and native shadow come from the system. Keep frozen, annotated pixels.
    ctx.drawImage(mask, 0, 0);
    ctx.globalCompositeOperation = 'source-atop';
    ctx.drawImage(source, (out.width - width) / 2, (out.height - height) / 2);
  } else {
    ctx.beginPath();
    ctx.roundRect(padding, padding, width, height, radius);
    if (padding) {
      ctx.save();
      ctx.shadowBlur = blur;
      ctx.shadowOffsetY = offsetY;
      ctx.shadowColor = shadowColor;
      ctx.fill();
      ctx.restore();
      // Use the existing anti-aliased outline instead of clipping the edge twice.
      ctx.globalCompositeOperation = 'source-atop';
    } else {
      ctx.clip();
    }
    ctx.drawImage(source, padding, padding);
  }
  return out;
}
