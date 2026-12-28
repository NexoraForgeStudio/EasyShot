import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Pause, Play, SpeakerHigh, SpeakerSlash } from '@phosphor-icons/react';
import type { RecordingProject } from '../shared/model';
import { t } from '../shared/messages';

function clock(ms: number) { return `${Math.floor(ms / 60000).toString().padStart(2, '0')}:${Math.floor(ms / 1000 % 60).toString().padStart(2, '0')}`; }
export interface CompoundPlayerHandle { seek(at: number): void }
export const RecordingCompoundPlayer = forwardRef<CompoundPlayerHandle, { project: RecordingProject; onError: (message: string) => void; onTime?: (ms: number) => void }>(
  function RecordingCompoundPlayer({ project, onError, onTime }, handle) {
    const sources = project.sources ?? [], starts = sources.map((_, index) => sources.slice(0, index).reduce((sum, source) => sum + source.durationMs, 0));
    const [index, setIndex] = useState(0), [offset, setOffset] = useState(0), [playing, setPlaying] = useState(false), [muted, setMuted] = useState(false);
    const video = useRef<HTMLVideoElement>(null), pending = useRef<number | undefined>(undefined), playOnLoad = useRef(false);
    const source = sources[index], total = project.durationMs, playhead = Math.min(total, (starts[index] ?? 0) + offset);
    function locate(at: number) {
      const clamped = Math.max(0, Math.min(total, Number.isFinite(at) ? at : 0));
      const found = sources.findIndex((member, memberIndex) => clamped < starts[memberIndex] + member.durationMs);
      const member = found < 0 ? Math.max(0, sources.length - 1) : found;
      return { index: member, offset: Math.max(0, Math.min(sources[member]?.durationMs ?? 0, clamped - (starts[member] ?? 0))) };
    }
    function seekTo(at: number, playAfter = false) {
      if (!sources.length) return;
      const target = locate(at);
      setOffset(target.offset);onTime?.((starts[target.index] ?? 0) + target.offset);
      if (target.index === index) {
        const element = video.current;
        if (element) element.currentTime = target.offset / 1000;
        if (playAfter) void element?.play().catch(error => { setPlaying(false);onError(t('无法播放合并预览：{error}', { error: String(error) })); });
        return;
      }
      pending.current = target.offset;playOnLoad.current = playAfter;setIndex(target.index);
    }
    useImperativeHandle(handle, () => ({ seek: at => seekTo(at, playing) }), [sources, index, playing]);
    function toggle() {
      const element = video.current;
      if (!element) return;
      if (playing) { element.pause();setPlaying(false);return; }
      if (index === sources.length - 1 && element.currentTime * 1000 >= (source?.durationMs ?? 0) - 60) { seekTo(0, true);return; }
      void element.play().catch(error => { setPlaying(false);onError(t('无法播放合并预览：{error}', { error: String(error) })); });
    }
    function advance() {
      if (index + 1 < sources.length) {
        pending.current = 0;playOnLoad.current = true;setOffset(0);setIndex(index + 1);
      } else { setPlaying(false);setOffset(source?.durationMs ?? 0); }
    }
    function loaded() {
      const element = video.current;
      if (!element) return;
      const at = pending.current;
      pending.current = undefined;
      if (at !== undefined && at > 0) element.currentTime = Math.min(at / 1000, Math.max(0, (source?.durationMs ?? 0) / 1000 - 0.001));
      if (playOnLoad.current) {
        playOnLoad.current = false;
        void element.play().catch(error => { setPlaying(false);onError(t('无法播放合并预览：{error}', { error: String(error) })); });
      }
    }
    return <div className="record-preview editor-preview">
      <div className="editor-preview-frame">
        <video ref={video} key={index} src={source ? `easyshot-media://recording/${source.id}${source.role === 'screen' ? '/screen' : ''}` : undefined} muted={muted} preload="metadata" aria-label={t('录制预览')}
          onLoadedMetadata={loaded} onTimeUpdate={() => { const element = video.current;if (element) { const value = element.currentTime * 1000;setOffset(value);onTime?.((starts[index] ?? 0) + value); } }}
          onPlay={() => setPlaying(true)} onPause={() => { if (!playOnLoad.current) setPlaying(false); }} onEnded={advance}
          onError={() => { if (video.current?.error) onError(t('合并成员预览读取失败；请确认成员录屏仍然存在')); }} />
      </div>
      <div className="editor-playbar">
        <input className="editor-progress" aria-label={t('录制预览进度')} type="range" min="0" max={total / 1000} step="0.01" value={Math.min(playhead, total / 1000)} onChange={event => seekTo(Number(event.target.value) * 1000, playing)} />
        <div className="editor-playbar-row">
          <button className="icon-button" type="button" aria-label={muted ? t('取消静音录制预览') : t('静音录制预览')} aria-pressed={muted} onClick={() => setMuted(value => !value)}>{muted ? <SpeakerSlash size={18} /> : <SpeakerHigh size={18} />}</button>
          <button className="icon-button editor-play" type="button" aria-label={playing ? t('暂停录制预览') : t('播放录制预览')} onClick={toggle}>{playing ? <Pause size={20} weight="fill" /> : <Play size={20} weight="fill" />}</button>
          <span className="editor-time"><time>{clock(playhead)}</time><span aria-hidden="true"> / </span><time>{clock(total)}</time></span>
          <span className="editor-member" role="status">{t('第 {index} / {count} 条 · {duration}', { index: index + 1, count: sources.length, duration: clock(source?.durationMs ?? 0) })}</span>
          <span className="editor-preview-meta">{t('合并 {count} 条 · 成员源文件不被修改', { count: sources.length })}</span>
        </div>
      </div>
    </div>;
  });
