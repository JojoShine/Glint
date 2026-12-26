export interface FrameRGBA {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface OverlapResult {
  offsetY: number;
  confidence: number;
  identical: boolean;
  lowConfidence?: boolean;
}

export interface StitchResult {
  frame: FrameRGBA;
  stoppedReason: 'completed' | 'identical_bottom' | 'max_height' | 'low_confidence';
}

export const DEFAULT_MAX_LONGSHOT_HEIGHT = 16000;

function rowDiffNormalized(
  a: Uint8ClampedArray,
  rowA: number,
  b: Uint8ClampedArray,
  rowB: number,
  width: number,
  strideX: number,
): number {
  let total = 0;
  let samples = 0;
  const baseA = rowA * width * 4;
  const baseB = rowB * width * 4;
  for (let x = 0; x < width; x += strideX) {
    const offA = baseA + x * 4;
    const offB = baseB + x * 4;
    total +=
      Math.abs(a[offA] - b[offB]) +
      Math.abs(a[offA + 1] - b[offB + 1]) +
      Math.abs(a[offA + 2] - b[offB + 2]);
    samples += 3;
  }
  return samples === 0 ? 0 : total / (samples * 255);
}

export function findVerticalOverlap(prev: FrameRGBA, next: FrameRGBA): OverlapResult {
  if (prev.width !== next.width || prev.width === 0 || prev.height === 0 || next.height === 0) {
    return { offsetY: next.height, confidence: 0, identical: false };
  }

  const width = prev.width;
  const strideX = Math.max(1, Math.floor(width / 64));
  const minH = Math.min(prev.height, next.height);

  // Fast identical-frame check (scroll reached bottom)
  let zeroShiftDiff = 0;
  const sampleRows = Math.min(minH, 24);
  const rowStep = Math.max(1, Math.floor(minH / sampleRows));
  let checkedRows = 0;
  for (let r = 0; r < minH; r += rowStep) {
    zeroShiftDiff += rowDiffNormalized(prev.data, r, next.data, r, width, strideX);
    checkedRows++;
  }
  const avgZeroDiff = checkedRows > 0 ? zeroShiftDiff / checkedRows : 1;
  if (avgZeroDiff < 0.008) {
    return { offsetY: 0, confidence: 1 - avgZeroDiff, identical: true };
  }

  // Search for shift `delta` in [1, prev.height - minOverlap] where prev[delta..] matches next[0..]
  const minOverlap = Math.max(4, Math.min(12, Math.floor(minH / 8)));
  const maxShift = prev.height - minOverlap;

  let bestShift = next.height;
  let bestDiff = 1.0;

  for (let shift = 1; shift <= maxShift; shift++) {
    const overlapRows = Math.min(prev.height - shift, next.height);
    if (overlapRows < minOverlap) break;

    const testStep = Math.max(1, Math.floor(overlapRows / 18));
    let diffSum = 0;
    let count = 0;
    for (let k = 0; k < overlapRows; k += testStep) {
      diffSum += rowDiffNormalized(prev.data, shift + k, next.data, k, width, strideX);
      count++;
      if (count >= 4 && diffSum / count > bestDiff) {
        break; // early prune
      }
    }
    const avg = count > 0 ? diffSum / count : 1.0;
    if (avg < bestDiff) {
      bestDiff = avg;
      bestShift = shift;
    }
  }

  const confidence = Math.max(0, 1 - bestDiff * 4);
  if (bestDiff > 0.14) {
    // Low-confidence overlap: reject instead of blindly duplicating the full frame
    return { offsetY: 0, confidence, identical: false, lowConfidence: true };
  }

  return { offsetY: bestShift, confidence, identical: false, lowConfidence: false };
}

export function stitchFrames(
  frames: readonly FrameRGBA[],
  maxHeightPx = DEFAULT_MAX_LONGSHOT_HEIGHT,
): StitchResult {
  if (frames.length === 0) {
    return {
      frame: { width: 0, height: 0, data: new Uint8ClampedArray(0) },
      stoppedReason: 'completed',
    };
  }

  const width = frames[0].width;
  const maxH = Math.max(1, Math.floor(maxHeightPx));

  // Track segments to copy into final buffer: each segment is (frameIndex, srcStartRow, rowCount)
  const segments: Array<{ frameIndex: number; srcY: number; rows: number }> = [];
  const firstRows = Math.min(frames[0].height, maxH);
  segments.push({ frameIndex: 0, srcY: 0, rows: firstRows });
  let totalHeight = firstRows;
  let stoppedReason: 'completed' | 'identical_bottom' | 'max_height' | 'low_confidence' =
    firstRows < frames[0].height ? 'max_height' : 'completed';

  for (let i = 1; i < frames.length; i++) {
    if (stoppedReason !== 'completed') break;
    const prev = frames[i - 1];
    const curr = frames[i];
    if (curr.width !== width) continue;

    const overlap = findVerticalOverlap(prev, curr);
    if (overlap.lowConfidence) {
      stoppedReason = 'low_confidence';
      break;
    }
    if (overlap.identical || overlap.offsetY === 0) {
      stoppedReason = 'identical_bottom';
      break;
    }

    const newRows = Math.min(curr.height, overlap.offsetY);
    const srcStart = curr.height - newRows;
    if (newRows <= 0) {
      stoppedReason = 'identical_bottom';
      break;
    }

    const remainingBudget = maxH - totalHeight;
    if (remainingBudget <= 0) {
      stoppedReason = 'max_height';
      break;
    }

    const rowsToAppend = Math.min(newRows, remainingBudget);
    segments.push({ frameIndex: i, srcY: srcStart, rows: rowsToAppend });
    totalHeight += rowsToAppend;

    if (rowsToAppend < newRows || totalHeight >= maxH) {
      stoppedReason = 'max_height';
      break;
    }
  }

  const out = new Uint8ClampedArray(width * totalHeight * 4);
  let destRow = 0;
  const rowBytes = width * 4;
  for (const seg of segments) {
    const src = frames[seg.frameIndex].data;
    const byteStart = seg.srcY * rowBytes;
    const byteEnd = (seg.srcY + seg.rows) * rowBytes;
    out.set(src.subarray(byteStart, byteEnd), destRow * rowBytes);
    destRow += seg.rows;
  }

  return {
    frame: { width, height: totalHeight, data: out },
    stoppedReason,
  };
}
