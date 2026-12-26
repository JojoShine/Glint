export interface OcrLine {
  text: string;
  confidence: number;
}

export interface OcrResult {
  text: string;
  lines: OcrLine[];
  qrCodes: string[];
}

export type OcrContentKind = 'both' | 'qr-only' | 'text-only' | 'empty';

export function normalizeOcrResult(
  raw: Partial<OcrResult> | null | undefined,
): OcrResult {
  const text = typeof raw?.text === 'string' ? raw.text : '';
  const lines = Array.isArray(raw?.lines)
    ? raw.lines
        .filter(
          (item): item is OcrLine =>
            Boolean(item) &&
            typeof item.text === 'string' &&
            item.text.trim().length > 0,
        )
        .map((item) => ({
          text: item.text.trim(),
          confidence:
            typeof item.confidence === 'number' && Number.isFinite(item.confidence)
              ? item.confidence
              : 0,
        }))
    : [];

  const seen = new Set<string>();
  const qrCodes: string[] = [];
  if (Array.isArray(raw?.qrCodes)) {
    for (const item of raw.qrCodes) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        qrCodes.push(trimmed);
      }
    }
  }

  return { text, lines, qrCodes };
}

/**
 * Strictly validates that a decoded QR payload is an http:// or https:// URL
 * before exposing the "打开链接" action.
 */
export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

export function classifyOcrContent(result: OcrResult): OcrContentKind {
  const hasText = result.text.trim().length > 0;
  const hasQr = result.qrCodes.length > 0;
  if (hasText && hasQr) return 'both';
  if (hasQr) return 'qr-only';
  if (hasText) return 'text-only';
  return 'empty';
}
