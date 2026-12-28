import { useEffect, useRef, useState } from 'react';
import { Record } from '@phosphor-icons/react';
import type { RecordingClip } from '../shared/model';
import { recordingPoster } from '../recording-thumbnails';

const posters = new Map<string, string>();

export function RecordingLibraryThumbnail({ clip }: { clip: RecordingClip }) {
  const key = `${clip.id}:${clip.bytes}:${clip.durationMs}`;
  const [poster, setPoster] = useState(() => posters.get(key));
  const stage = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const cached = posters.get(key);
    setPoster(cached);
    if (cached) return;
    const controller = new AbortController();
    let started = false;
    const load = async () => {
      if (started || controller.signal.aborted) return;
      started = true;
      try {
        let id = clip.id, source: 'master' | 'screen' = 'master', durationMs = clip.durationMs;
        if (clip.compound) {
          const result = await window.easyshot.recordingProject(clip.id);
          if (!result.ok) return;
          const first = result.value?.sources?.[0];
          if (!first) return;
          id = first.id;source = first.role;durationMs = first.durationMs;
        }
        const url = await recordingPoster(id, source, durationMs, controller.signal);
        if (controller.signal.aborted) return;
        if (posters.size >= 100) posters.delete(posters.keys().next().value!);
        posters.set(key, url);setPoster(url);
      } catch {
        if (!controller.signal.aborted) setPoster(undefined);
      }
    };
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { observer.disconnect();void load(); }
    }, { rootMargin: '160px' });
    if (stage.current) observer.observe(stage.current);
    return () => { observer.disconnect();controller.abort(); };
  }, [key, clip.id, clip.bytes, clip.durationMs, clip.compound]);
  return <span ref={stage} className="library-record-preview">
    {poster ? <><img className="library-thumb library-record-poster" src={poster} alt="" /><span className="library-record-badge"><Record size={12} aria-hidden="true" /></span></>
      : <span className="library-thumb library-record-thumb"><Record size={26} aria-hidden="true" /></span>}
  </span>;
}