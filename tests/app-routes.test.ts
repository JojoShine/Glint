import { describe, expect, it } from 'vitest';
import { resolveWindowKind } from '../src/lib/tauri-bridge';

describe('resolveWindowKind', () => {
  it('resolves window mode from query string and defaults safely', () => {
    expect(resolveWindowKind('?window=beautify')).toBe('beautify');
    expect(resolveWindowKind('?window=overlay&mode=longshot')).toBe('overlay');
    expect(resolveWindowKind('?window=pin&id=123')).toBe('pin');
    expect(resolveWindowKind('?window=ocr')).toBe('ocr');
    expect(resolveWindowKind('?window=library')).toBe('library');
    expect(resolveWindowKind('?window=countdown')).toBe('countdown');
    expect(resolveWindowKind('?window=unknown')).toBe('settings');
    expect(resolveWindowKind('')).toBe('settings');
  });
});
