import { describe, expect, it } from 'vitest';
import {
  clampOpacity,
  clampZoom,
  computeCollapsedSize,
} from '../../src/windows/pin/pin-math';

describe('pin-math', () => {
  it('clamps pin zoom between 0.2 and 4.0 and opacity between 0.2 and 1.0', () => {
    expect(clampZoom(0.05)).toBe(0.2);
    expect(clampZoom(1.5)).toBe(1.5);
    expect(clampZoom(6.0)).toBe(4.0);

    expect(clampOpacity(0.1)).toBe(0.2);
    expect(clampOpacity(0.75)).toBe(0.75);
    expect(clampOpacity(1.4)).toBe(1.0);
  });

  it('computes compact collapsed bar dimensions for double-click fold', () => {
    expect(computeCollapsedSize(640, 480)).toEqual({ width: 220, height: 34 });
    expect(computeCollapsedSize(120, 90)).toEqual({ width: 160, height: 34 });
  });
});
