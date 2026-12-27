import { describe, expect, it } from 'vitest';
import { captureLayout, DEFAULT_APPEARANCE } from '../../src/lib/capture-appearance';

describe('capture appearance', () => {
  const defaults = DEFAULT_APPEARANCE;
  it('preserves source pixels and leaves room for the full shadow', () => {
    expect(captureLayout(640, 480, defaults)).toEqual({
      radius: 8, padding: 28, blur: 16, offsetY: 4, shadowColor: 'rgba(0, 0, 0, 0.15)',
    });
  });

  it('does not pad a corners-only crop or over-round a tiny one', () => {
    expect(captureLayout(6, 10, { ...defaults, shadow: false }))
      .toMatchObject({ radius: 3, padding: 0 });
  });

  it('supports square edges, custom colors and negative offsets', () => {
    expect(captureLayout(100, 50, {
      ...defaults, rounded: false, shadowColor: '#0080ff', opacity: 25, offsetY: -7,
    })).toMatchObject({ radius: 0, padding: 31, shadowColor: 'rgba(0, 128, 255, 0.25)' });
  });

  it('returns original bounds on opt-out and respects a separate window shadow opt-out', () => {
    expect(captureLayout(100, 50, { ...defaults, enabled: false }))
      .toMatchObject({ radius: 0, padding: 0 });
    expect(captureLayout(100, 50, defaults, false)).toMatchObject({ radius: 8, padding: 0 });
    expect(captureLayout(100, 50, { ...defaults, opacity: 0 }).padding).toBe(0);
  });
});
