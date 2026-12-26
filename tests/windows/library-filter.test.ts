import { describe, expect, it } from 'vitest';
import {
  ClipboardEntryDto,
  filterClipboardEntries,
  filterPinItems,
  PinItemDto,
} from '../../src/windows/library/library-filter';

describe('library-filter', () => {
  const pins: PinItemDto[] = [
    { id: '1', filePath: '/tmp/a.png', width: 400, height: 300, createdAt: '2026-12-26', note: 'Release checklist' },
    { id: '2', filePath: '/tmp/b.png', width: 200, height: 100, createdAt: '2026-12-26', note: 'API latency graph' },
  ];

  const clips: ClipboardEntryDto[] = [
    { id: 'c1', sourceBundle: 'com.apple.Safari', createdAt: '2026-12-26', content: { kind: 'text', text: 'https://apple.com/design' } },
    { id: 'c2', sourceBundle: 'com.apple.Preview', createdAt: '2026-12-26', content: { kind: 'image', imagePath: '/tmp/img.png', width: 800, height: 600 } },
  ];

  it('filters pin items case-insensitively by note or file path', () => {
    expect(filterPinItems(pins, '')).toHaveLength(2);
    expect(filterPinItems(pins, 'LATENCY').map((p) => p.id)).toEqual(['2']);
  });

  it('filters clipboard entries by text content or source bundle', () => {
    expect(filterClipboardEntries(clips, 'apple.com').map((c) => c.id)).toEqual(['c1']);
    expect(filterClipboardEntries(clips, 'preview').map((c) => c.id)).toEqual(['c2']);
  });
});
