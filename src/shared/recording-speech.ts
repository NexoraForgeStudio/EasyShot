import type { RecordingTimeline, RecordingTextLayer, SpeechWord } from './model.ts';
import { recordingPlaybackSegments, recordingSegmentSpeed, timelineDuration } from './recording-timeline.ts';
import { defaultRecordingTextLayer } from './recording-text.ts';

export function sentences(words: SpeechWord[]) {
  const groups: SpeechWord[] = [];
  for (const word of words) {
    const last = groups.at(-1);
    if (!last || /[。！？.!?]$/.test(last.text) || word.start-last.end > 500 ||
      word.end-last.start > 3800 || last.text.length+word.text.length > 42) groups.push({...word,text:word.text.trim()});
    else { last.end = word.end;last.text += word.text; }
  }
  return groups;
}

export function speechCaptions(timeline:RecordingTimeline, words:SpeechWord[], height:number, grouped=false) {
  const total = timelineDuration(timeline);
  const manual = (timeline.texts ?? []).filter(item=>!item.id.startsWith('asr_'));
  const layers: RecordingTextLayer[] = [];
  let elapsed = 0;
  for (const segment of recordingPlaybackSegments(timeline)) {
    const rate = recordingSegmentSpeed(timeline,segment);
    const retained = words.filter(w=> (w.start+w.end)/2 >= segment.start && (w.start+w.end)/2 < segment.end);
    for (const line of grouped ? retained : sentences(retained)) {
      const a = Math.round(elapsed+(Math.max(segment.start,line.start)-segment.start)/rate);
      const b = Math.round(elapsed+(Math.min(segment.end,line.end)-segment.start)/rate);
      const start = timeline.reverse ? total-b : a, end = timeline.reverse ? total-a : b;
      if (end-start < 100) continue;
      layers.push({...defaultRecordingTextLayer('asr_'+layers.length,total),start,end,text:line.text,size:Math.max(12,Math.min(72,Math.round(height*.052)))});
    }
    elapsed += (segment.end-segment.start)/rate;
  }
  if (!layers.length) throw Error('No speech in selection');
  return [...manual,...layers];
}

export function findQuote(words:SpeechWord[], quote:string) {
  const normalize = (text:string)=>text.toLowerCase().replace(/[\p{P}\s]/gu,'');
  const needle = normalize(quote);
  if (!needle) return;
  let found: SpeechWord | undefined;
  for (let i=0;i<words.length;i++) {
    let text='';
    for (let j=i;j<words.length;j++) {
      text += normalize(words[j].text);
      if (!needle.startsWith(text)) break;
      if (text===needle) {
        if (found) return;
        found = {start:words[i].start,end:words[j].end,text:quote};
        break;
      }
    }
  }
  return found;
}
