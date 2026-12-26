import { describe, expect, it } from 'vitest';
import {
  BEAUTIFY_PRESETS,
  computeBeautifyLayout,
} from '../../src/lib/beautify-render';

describe('beautify-render', () => {
  it('computes exact output dimensions including padding and optional macOS titlebar height', () => {
    const noShell = computeBeautifyLayout(800, 500, {
      presetId: 'sky',
      padding: 40,
      borderRadius: 12,
      shadowStrength: 0.5,
      showWindowShell: false,
      scale: 2,
    });
    const withShell = computeBeautifyLayout(800, 500, {
      presetId: 'sky',
      padding: 40,
      borderRadius: 12,
      shadowStrength: 0.5,
      showWindowShell: true,
      scale: 2,
    });

    expect(noShell).toMatchObject({
      totalWidth: 880,
      totalHeight: 580,
      exportWidth: 1760,
      exportHeight: 1160,
      titlebarHeight: 0,
    });
    expect(withShell.totalHeight).toBe(noShell.totalHeight + 36);
    expect(withShell.exportHeight).toBe((noShell.totalHeight + 36) * 2);
  });

  it('exposes 6 Apple-tuned minimalist gradient presets', () => {
    expect(BEAUTIFY_PRESETS).toHaveLength(6);
  });
});
