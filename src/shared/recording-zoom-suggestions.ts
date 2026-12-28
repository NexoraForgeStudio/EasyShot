import type { RecordingProjectEvent, RecordingTimeline, RecordingZoom } from './model.js';
import { MAX_RECORDING_ZOOMS } from './recording-composition.ts';
import { parseRecordingTimeline } from './recording-timeline.ts';

export function suggestRecordingZooms(timeline: RecordingTimeline, duration: number, events: readonly RecordingProjectEvent[], cursorCapture?: 'independent'): RecordingZoom[] {
  const parsed = parseRecordingTimeline(timeline, duration, true, events, cursorCapture);
  if (parsed.source !== 'screen') return [];
  const existing = parsed.composition?.zooms ?? [], result: RecordingZoom[] = [];
  const available = MAX_RECORDING_ZOOMS - existing.length;
  if (!available) return result;
  const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;
  for (const event of events) {
    if (event.type !== 'click') continue;
    const segment = parsed.segments.find(s => event.at >= s.start && event.at < s.end);
    if (!segment) continue;
    const candidate = { start: Math.max(segment.start, event.at - 400), end: Math.min(segment.end, event.at + 1200),
      scale: 2, transition: 300, x: event.x, y: event.y, follow: false };
    if (existing.some(z => overlaps(z, candidate))) continue;
    const previous = result.at(-1);
    if (previous && overlaps(previous, candidate)) {
      if (Math.hypot(previous.x - candidate.x, previous.y - candidate.y) <= 0.15 && candidate.end - previous.start <= 4000) {
        previous.end = Math.max(previous.end, candidate.end);
        previous.transition = Math.min(300, Math.floor((previous.end - previous.start) / 2));
        continue;
      }
      candidate.start = previous.end;
    }
    if (candidate.end - candidate.start < 100 || result.length >= available) continue;
    candidate.transition = Math.min(300, Math.floor((candidate.end - candidate.start) / 2));
    result.push(candidate);
  }
  return result;
}

// Group nearby interactions into one move. When there is no pointer track,
// add a gentle centre push on the longest uninterrupted part of each take.
export function smartMoves(timeline: RecordingTimeline, events: readonly RecordingProjectEvent[]): RecordingZoom[] {
  const existing = timeline.composition?.zooms ?? [], result:RecordingZoom[] = [];
  const clicks = events.flatMap(e=>e.type==='click'?[e]:[]).sort((a,b)=>a.at-b.at);
  const add = (move:RecordingZoom) => {
    if (existing.length+result.length >= MAX_RECORDING_ZOOMS || move.end-move.start < 500) return;
    if ([...existing,...result].some(z=>z.start<move.end && z.end>move.start)) return;
    result.push({...move,cinematic:true,transition:Math.min(move.transition,Math.floor((move.end-move.start)/2))});
  };
  for (const segment of timeline.segments) {
    const hits = clicks.filter(e=>e.at>=segment.start && e.at<segment.end);
    if (!hits.length) {
      if (segment.end-segment.start<900) continue;
      const end = Math.min(segment.end,segment.start+6000);
      add({start:segment.start,end,scale:1.12,transition:Math.floor((end-segment.start)*.48),x:.5,y:.5,follow:false});
      continue;
    }
    for (let i=0;i<hits.length;i++) {
      const first=hits[i];
      while (i+1<hits.length && hits[i+1].at-hits[i].at<1600 && hits[i+1].at-first.at<5000) i++;
      const start=Math.max(segment.start,first.at-450), end=Math.min(segment.end,hits[i].at+1050);
      const moving=Math.hypot(first.x-hits[i].x,first.y-hits[i].y)>.12;
      add({start,end,x:first.x,y:first.y,scale:moving?1.5:1.8,transition:420,follow:moving,
        ...(moving?{followSpeed:.4,focusMargin:.32}:{})});
    }
  }
  return result;
}
