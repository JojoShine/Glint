export const MIN_PIN_ZOOM = 0.2;
export const MAX_PIN_ZOOM = 4.0;
export const MIN_PIN_OPACITY = 0.2;
export const MAX_PIN_OPACITY = 1.0;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1.0;
  return Math.max(MIN_PIN_ZOOM, Math.min(MAX_PIN_ZOOM, zoom));
}

export function clampOpacity(opacity: number): number {
  if (!Number.isFinite(opacity)) return 1.0;
  return Math.max(MIN_PIN_OPACITY, Math.min(MAX_PIN_OPACITY, opacity));
}

export function computeCollapsedSize(
  width: number,
  _height: number,
): { width: number; height: number } {
  const safeW = Number.isFinite(width) ? Math.max(160, Math.min(220, Math.round(width))) : 200;
  return { width: safeW, height: 34 };
}
