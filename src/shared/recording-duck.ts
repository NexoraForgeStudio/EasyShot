import type { RecordingTimeline } from './model.ts';
import { recordingPlaybackSegments, recordingSegmentSpeed, timelineDuration } from './recording-timeline.ts';
import { recordingAudioParts } from './recording-post.ts';

export function duckRanges(timeline: RecordingTimeline) {
  const duration = timelineDuration(timeline);
  const ranges = recordingAudioParts(timeline.audio, 'voiceover').filter(part => part.volume > 0)
    .map(part => ({ start: part.start, end: part.start + part.duration }));
  if (!timeline.track?.muted && !timeline.audio?.muted && timeline.audio?.volume !== 0) {
    let offset = 0;
    for (const segment of recordingPlaybackSegments(timeline)) {
      const speed = recordingSegmentSpeed(timeline, segment);
      for (const range of timeline.duckMusic ?? []) {
        const start = offset + (Math.max(segment.start, range.start) - segment.start) / speed;
        const end = offset + (Math.min(segment.end, range.end) - segment.start) / speed;
        if (end > start) ranges.push(timeline.reverse ? { start: duration - end, end: duration - start } : { start, end });
      }
      offset += (segment.end - segment.start) / speed;
    }
  }
  const merged: typeof ranges = [];
  for (const range of ranges.sort((a,b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && range.start <= last.end + 300) last.end = Math.max(last.end, range.end);
    else merged.push(range);
  }
  return merged;
}

export function duckFilter(timeline: RecordingTimeline) {
  if (!timeline.duckMusic) return '';
  const ranges = duckRanges(timeline), filters: string[] = [];
  // Bound expression depth when rendering a long recording.
  for (let i = 0; i < ranges.length; i += 32) {
    const terms = ranges.slice(i, i + 32).map(({start,end}) =>
      `clip(min((t-${Math.round(start)/1000}+0.08)/0.08,(${Math.round(end)/1000}+0.22-t)/0.22),0,1)`);
    filters.push(`volume='1-0.75*(${terms.join('+')})':eval=frame`);
  }
  return filters.length ? ',' + filters.join(',') : '';
}
