import { describe, expect, it } from 'vitest';
import { formatKeyEventToShortcut } from '../../src/lib/shortcut-format';

describe('shortcut-format', () => {
  it('uses physical key code on macOS Option+letter so dead/accented e.key does not corrupt bindings', () => {
    // On macOS, pressing Option+A produces e.key === 'å', e.code === 'KeyA'
    expect(
      formatKeyEventToShortcut({
        metaKey: false,
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
        key: 'å',
        code: 'KeyA',
      }),
    ).toBe('Alt+A');

    expect(
      formatKeyEventToShortcut({
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
        key: '!',
        code: 'Digit1',
      }),
    ).toBe('Cmd+Shift+1');
  });
});
