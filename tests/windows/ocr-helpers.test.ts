import { describe, expect, it } from 'vitest';
import { formatBridgeError } from '../../src/lib/tauri-bridge';
import {
  classifyOcrContent,
  isSafeHttpUrl,
  normalizeOcrResult,
} from '../../src/windows/ocr/ocr-helpers';

describe('ocr-helpers', () => {
  it('normalizes OCR results and deduplicates trimmed QR codes', () => {
    const res = normalizeOcrResult({
      text: 'Hello Glint',
      lines: [
        { text: '  Hello Glint  ', confidence: 0.99 },
        { text: '   ', confidence: 0.1 },
      ],
      qrCodes: [
        ' https://example.com/glint-qr ',
        'https://example.com/glint-qr',
        '',
        'WIFI:T:WPA;S:Glint;;',
      ],
    });

    expect(res.text).toBe('Hello Glint');
    expect(res.lines).toEqual([{ text: 'Hello Glint', confidence: 0.99 }]);
    expect(res.qrCodes).toEqual([
      'https://example.com/glint-qr',
      'WIFI:T:WPA;S:Glint;;',
    ]);
  });

  it('classifies QR-only screenshots as valid qr-only content instead of empty/error', () => {
    const qrOnly = normalizeOcrResult({
      text: '',
      lines: [],
      qrCodes: ['https://example.com/glint-qr'],
    });
    expect(classifyOcrContent(qrOnly)).toBe('qr-only');

    const textOnly = normalizeOcrResult({
      text: '你好世界',
      lines: [{ text: '你好世界', confidence: 0.98 }],
      qrCodes: [],
    });
    expect(classifyOcrContent(textOnly)).toBe('text-only');

    const both = normalizeOcrResult({
      text: '扫码访问',
      lines: [{ text: '扫码访问', confidence: 0.97 }],
      qrCodes: ['https://example.com/glint-qr'],
    });
    expect(classifyOcrContent(both)).toBe('both');

    expect(classifyOcrContent(normalizeOcrResult({}))).toBe('empty');
  });

  it('strictly validates safe http/https URLs and blocks dangerous schemes', () => {
    expect(isSafeHttpUrl('https://example.com/glint-qr')).toBe(true);
    expect(isSafeHttpUrl('http://localhost:1420/path?q=1')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeHttpUrl('data:text/html,<h1>x</h1>')).toBe(false);
    expect(isSafeHttpUrl('ftp://example.com/a')).toBe(false);
    expect(isSafeHttpUrl('just plain text')).toBe(false);
    expect(isSafeHttpUrl('https://example.com/has space')).toBe(false);
  });

  it('formats structured PlatformError objects cleanly without [object Object]', () => {
    expect(
      formatBridgeError({ kind: 'failed', message: 'Apple Vision OCR failed' }),
    ).toBe('Apple Vision OCR failed');
    expect(formatBridgeError(new Error('network timeout'))).toBe('network timeout');
    expect(formatBridgeError('plain error')).toBe('plain error');
  });
});
