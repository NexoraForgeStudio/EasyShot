import type { RecordingSegment } from './model.ts';

export type Gap = { start: number; end: number };

// Measure the loudest channel per 20 ms window. Keep 120 ms on both sides of speech.
export function silenceRanges(channels: Float32Array[], rate: number, db: number, minimum: number): Gap[] {
  const stride = Math.round(rate / 50), limit = 10 ** (db / 10);
  const gaps: Gap[] = [];
  let start = 0;
  const length = channels[0].length;
  for (let i = 0; i < length; i += stride) {
    const end = Math.min(i + stride, length);
    const loud = channels.some(channel => {
      let power = 0;
      for (let j = i; j < end; j++) power += channel[j] ** 2;
      return power >= limit * (end - i);
    });
    if (loud || end === length) {
      const stop = Math.round((loud ? i : end) * 1000 / rate);
      if (stop - start >= minimum) gaps.push({ start: start + 120, end: stop - 120 });
      start = Math.round(end * 1000 / rate);
    }
  }
  return gaps;
}

export function cutGaps(segments: RecordingSegment[], gaps: Gap[]) {
  return segments.flatMap(segment => {
    const pieces: RecordingSegment[] = [];
    let start = segment.start;
    for (const gap of gaps) {
      if (gap.end <= start || gap.start >= segment.end) continue;
      if (gap.start - start >= 100) pieces.push({ ...segment, start, end: gap.start });
      start = gap.end;
    }
    if (segment.end - start >= 100) pieces.push({ ...segment, start });
    return pieces;
  });
}

// Detect activity on the source clock so later cuts and speed changes can reuse it.
export function activityRanges(channels: Float32Array[], rate: number, duration: number) {
  const result: Gap[] = [];
  let start = 0;
  for (const gap of silenceRanges(channels, rate, -36, 650)) {
    if (gap.start - start > 150) result.push({ start, end: Math.min(duration, gap.start) });
    start = gap.end;
  }
  if (duration - start > 150) result.push({ start, end: duration });
  return result;
}
