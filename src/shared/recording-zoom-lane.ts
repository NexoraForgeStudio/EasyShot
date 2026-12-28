import type { RecordingTimeline, RecordingZoom } from './model.ts';
import { DEFAULT_RECORDING_ZOOM_FOCUS_MARGIN, DEFAULT_RECORDING_ZOOM_FOLLOW_SPEED } from './recording-composition.ts';
import { recordingPlaybackSegments, recordingReverse, recordingSegmentSpeed, timelineDuration } from './recording-timeline.ts';

/** The zoom parser rejects a shorter range, so the lane never drags one below it either. */
const MIN_ZOOM_SPAN_MS = 100;

/**
 * One interval is stored in the original recording clock, but the timeline ruler runs on the output
 * clock: cuts, speed and repeat each move it. A range that straddles a removed gap therefore draws
 * as two clips, and each one carries the source limits it may be dragged inside.
 */
export interface RecordingZoomSpan {
  zoom: number;
  sourceStart: number; sourceEnd: number;
  outputStart: number; outputEnd: number;
  speed: number; reversed: boolean;
  limitStart: number; limitEnd: number;
}

type ZoomLaneTimeline = Pick<RecordingTimeline, 'segments' | 'speed' | 'repeat' | 'reverse'>;

export function recordingZoomSpans(timeline: ZoomLaneTimeline, zooms: readonly RecordingZoom[]): RecordingZoomSpan[] {
  const reversed = recordingReverse(timeline), total = timelineDuration(timeline);
  const spans: RecordingZoomSpan[] = [];
  let elapsed = 0;
  for (const segment of recordingPlaybackSegments(timeline)) {
    const speed = recordingSegmentSpeed(timeline, segment);
    const from = elapsed, to = elapsed + (segment.end - segment.start) / speed;
    elapsed = to;
    zooms.forEach((zoom, index) => {
      if (zoom.enabled === false) return;
      const sourceStart = Math.max(zoom.start, segment.start), sourceEnd = Math.min(zoom.end, segment.end);
      if (sourceEnd - sourceStart < 1) return;
      const forwardStart = from + (sourceStart - segment.start) / speed, forwardEnd = from + (sourceEnd - segment.start) / speed;
      spans.push({
        zoom: index, sourceStart, sourceEnd, speed, reversed, limitStart: segment.start, limitEnd: segment.end,
        outputStart: reversed ? total - forwardEnd : forwardStart,
        outputEnd: reversed ? total - forwardStart : forwardEnd,
      });
    });
  }
  return spans;
}

const sourceShift = (span: RecordingZoomSpan, deltaOutputMs: number) => (span.reversed ? -1 : 1) * deltaOutputMs * span.speed;

export function recordingZoomMove(span: RecordingZoomSpan, deltaOutputMs: number) {
  const width = span.sourceEnd - span.sourceStart;
  const start = Math.min(span.limitEnd - width, Math.max(span.limitStart, span.sourceStart + sourceShift(span, deltaOutputMs)));
  return { sourceStart: Math.round(start), sourceEnd: Math.round(start + width) };
}

export function recordingZoomResize(span: RecordingZoomSpan, deltaOutputMs: number, edge: 'start' | 'end') {
  const shift = sourceShift(span, deltaOutputMs);
  if (edge === 'start') {
    return { sourceStart: Math.round(Math.min(span.sourceEnd - MIN_ZOOM_SPAN_MS, Math.max(span.limitStart, span.sourceStart + shift))), sourceEnd: span.sourceEnd };
  }
  return { sourceStart: span.sourceStart, sourceEnd: Math.round(Math.max(span.sourceStart + MIN_ZOOM_SPAN_MS, Math.min(span.limitEnd, span.sourceEnd + shift))) };
}

/** Adding twice without moving the playhead must not collide with the range that is already there. */
export function recordingZoomAdd({ zooms, head, durationMs }: { zooms: readonly RecordingZoom[]; head: number; durationMs: number }): RecordingZoom {
  const start = Math.round(Math.max(0, head, ...zooms.map(span => span.end)));
  const end = Math.min(durationMs, start + 1000);
  return {
    start, end, scale: 2, transition: Math.min(300, Math.floor((end - start) / 2)), x: 0.5, y: 0.5, follow: false, enabled: true,
    followSpeed: DEFAULT_RECORDING_ZOOM_FOLLOW_SPEED, focusMargin: DEFAULT_RECORDING_ZOOM_FOCUS_MARGIN,
  };
}
