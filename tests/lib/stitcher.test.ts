import { describe, expect, it } from 'vitest';
import {
  findVerticalOverlap,
  FrameRGBA,
  stitchFrames,
} from '../../src/lib/stitcher';

function makeStripedDocument(width: number, totalHeight: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * totalHeight * 4);
  for (let y = 0; y < totalHeight; y++) {
    // Rich row-unique pattern so overlap offset is unambiguous
    const r = (y * 17 + 23) % 256;
    const g = (y * 37 + 71) % 256;
    const b = (y * 53 + 113) % 256;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      buf[idx] = (r + x * 3) % 256;
      buf[idx + 1] = (g + x * 5) % 256;
      buf[idx + 2] = (b + x * 7) % 256;
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

function sliceFrame(
  doc: Uint8ClampedArray,
  width: number,
  startY: number,
  height: number,
): FrameRGBA {
  const start = startY * width * 4;
  const end = (startY + height) * width * 4;
  return {
    width,
    height,
    data: doc.slice(start, end),
  };
}

describe('stitcher', () => {
  it('stitches overlapping vertical frames cleanly and stops without duplicating static bottom frames', () => {
    const doc = makeStripedDocument(40, 120);
    const f1 = sliceFrame(doc, 40, 0, 60);
    const f2 = sliceFrame(doc, 40, 20, 60); // shifted down by 20px -> combined height 80
    const f3 = sliceFrame(doc, 40, 20, 60); // identical static bottom frame!

    const overlap = findVerticalOverlap(f1, f2);
    expect(overlap.identical).toBe(false);
    expect(overlap.offsetY).toBe(20);
    expect(overlap.confidence).toBeGreaterThan(0.95);

    const stitched = stitchFrames([f1, f2, f3]);
    expect(stitched.frame.width).toBe(40);
    expect(stitched.frame.height).toBe(80);
    expect(stitched.stoppedReason).toBe('identical_bottom');
  });

  it('enforces maxHeightPx OOM guard when frames exceed height budget', () => {
    const doc = makeStripedDocument(32, 240);
    const frames = [
      sliceFrame(doc, 32, 0, 60),
      sliceFrame(doc, 32, 40, 60),
      sliceFrame(doc, 32, 80, 60),
      sliceFrame(doc, 32, 120, 60),
    ];
    const stitched = stitchFrames(frames, 120);
    expect(stitched.frame.height).toBeLessThanOrEqual(120);
    expect(stitched.stoppedReason).toBe('max_height');
  });

  it('rejects low-confidence unrelated frames instead of blindly duplicating full frame height', () => {
    const f1: FrameRGBA = {
      width: 32,
      height: 40,
      data: new Uint8ClampedArray(32 * 40 * 4).fill(20),
    };
    const f2: FrameRGBA = {
      width: 32,
      height: 40,
      data: new Uint8ClampedArray(32 * 40 * 4).fill(230),
    };
    const stitched = stitchFrames([f1, f2]);
    expect(stitched.stoppedReason).toBe('low_confidence');
    expect(stitched.frame.height).toBe(40);
  });
});
