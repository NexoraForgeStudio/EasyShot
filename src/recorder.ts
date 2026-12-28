import type { DesktopAPI, RecordingAsset, RecordingClip, RecordingProjectEvent, RecordingProjectSetup, RecordingQuality, Result } from './shared/model';
import { MAX_RECORDING_MS } from './shared/media';
import { MAX_RECORDING_EVENTS } from './shared/recording-project';
import { recordingQualityPreset } from './shared/recording-quality';
import { t } from './shared/messages';

function unwrap<T>(result: Result<T>): T { if (!result.ok) throw new Error(result.error); return result.value; }
export type RecordingState = 'starting' | 'recording' | 'paused' | 'finishing' | 'finished';

export function recordingMime(): string | undefined {
  return ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find(type => MediaRecorder.isTypeSupported(type));
}

let warmEncoder: Promise<void> | undefined;
/** On Windows the first MediaRecorder of a renderer encodes nothing for its opening second — the take then either
 * starts a second late or, if it ends earlier, holds no video at all. A throwaway take pays that one-time pipeline
 * cost while the user is still choosing a region. Measured here: 0 bytes from a 400 ms first take against 8.4 KB
 * from the next one, and a 967 ms hole after the eleventh frame that a 60 ms warm-up removes. */
export function warmRecordingEncoder(): Promise<void> {
  warmEncoder ??= (async () => {
    const mime = recordingMime();
    if (!mime) return;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    canvas.getContext('2d')?.fillRect(0, 0, 8, 8);
    const stream = canvas.captureStream(10);
    try {
      const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 50_000 });
      const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
      recorder.start();
      await new Promise(resolve => setTimeout(resolve, 60));
      recorder.stop();
      await stopped;
    } catch { warmEncoder = undefined; } finally { stream.getTracks().forEach(track => track.stop()); }
  })();
  return warmEncoder;
}

export class RecordingSession {
  private api: DesktopAPI;
  private recorders: MediaRecorder[] = [];
  private streams: MediaStream[] = [];
  private project?: { setup: RecordingProjectSetup; screen: MediaStream; camera?: MediaStream; events: RecordingProjectEvent[] };
  private id?: string;
  private pending = Promise.resolve();
  private failure?: Error;
  private stopped?: Promise<RecordingClip>;
  private resolveStop?: (clip: RecordingClip) => void;
  private rejectStop?: (error: Error) => void;
  private started = 0;
  private accumulated = 0;
  private timer?: ReturnType<typeof setInterval>;
  private queued = 0;
  private limit = false;
  private byteLimit = false;
  private autoStopping = false;
  private finalizing = false;
  private trackListeners: { track: MediaStreamTrack; ended: () => void }[] = [];
  state: RecordingState = 'starting';
  constructor(api: DesktopAPI, private changed: (state: RecordingState) => void, private completed: (clip: RecordingClip, limit: boolean) => void, private failed: (error: Error) => void) { this.api = api; }
  private setState(state: RecordingState) { this.state = state; this.changed(state); }
  elapsed(): number { return this.accumulated + (this.state === 'recording' ? performance.now() - this.started : 0); }
  async start(stream: MediaStream, project?: { setup: RecordingProjectSetup; screen: MediaStream; camera?: MediaStream; events: RecordingProjectEvent[] }, canceled?: () => boolean, quality?: RecordingQuality, maxDurationMs = MAX_RECORDING_MS): Promise<boolean> {
    if (this.state !== 'starting' || this.id || this.recorders.length) throw new Error(t('录制会话不能重复启动'));
    if (project && quality !== undefined) project = { ...project, setup: { ...project.setup, quality } };
    this.project = project;
    const inputs: { role: RecordingAsset; stream: MediaStream }[] = [{ role: 'master', stream }];
    if (project) { inputs.push({ role: 'screen', stream: project.screen }); if (project.camera) inputs.push({ role: 'camera', stream: project.camera }); }
    this.streams = inputs.map(input => input.stream);
    try {
      if (!Number.isFinite(maxDurationMs) || maxDurationMs <= 0 || maxDurationMs > MAX_RECORDING_MS) throw new Error(t('无效的录制时长'));
      const preset = recordingQualityPreset(quality ?? project?.setup.quality);
      const mime = recordingMime();
      if (!mime) throw new Error(t('此平台无法编码 WebM 视频'));
      if (inputs.some(input => !input.stream.getVideoTracks().length || input.stream.getTracks().some(track => track.readyState !== 'live'))) {
        throw new Error(t('录制音视频来源已停止，请重新准备'));
      }
      this.id = unwrap(await (project ? this.api.beginRecordingProject(project.setup) : this.api.beginRecording()));
      if (canceled?.()) {
        unwrap(await this.api.discardRecording(this.id));
        this.id = undefined;
        unwrap(await this.api.endRecordingCapture());
        this.stopStreams();
        this.setState('finished'); return false;
      }
      this.stopped = new Promise((resolve, reject) => { this.resolveStop = resolve; this.rejectStop = reject; });
      this.stopped.catch(() => undefined);
      const ended = new Set<MediaRecorder>();
      for (const input of inputs) {
      const recorder = new MediaRecorder(input.stream, { mimeType: mime, videoBitsPerSecond: preset.bitsPerSecond });
      this.recorders.push(recorder);
      recorder.ondataavailable = event => {
        if (!event.data.size || this.byteLimit) return;
        this.queued++;
        if (this.queued > 8 * inputs.length) this.failure = new Error(t('磁盘写入速度不足，录制已停止；未完成数据保留在本地录制目录'));
        this.pending = this.pending.then(async () => {
          if (this.failure) return;
          const chunk = new Uint8Array(await event.data.arrayBuffer());
          const result = unwrap(await (project ? this.api.appendRecordingAsset(this.id!, input.role, chunk) : this.api.appendRecording(this.id!, chunk)));
          if (result.limitReached) { this.byteLimit = true; this.limit = true; this.autoStop(); }
        }).catch(error => { this.failure = error instanceof Error ? error : new Error(String(error)); this.autoStop(); })
          .finally(() => { this.queued--; });
        if (this.failure) this.autoStop();
      };
      recorder.onerror = () => { this.failure = new Error(t('视频编码失败，录制已停止')); this.autoStop(); };
      recorder.onstop = () => { ended.add(recorder); if (ended.size === inputs.length) void this.finalize(); };
      }
      for (const track of new Set(inputs.flatMap(input => input.stream.getTracks()))) {
        const ended = () => this.autoStop();
        track.addEventListener('ended', ended, { once: true }); this.trackListeners.push({ track, ended });
      }
      for (const recorder of this.recorders) recorder.start(1000);
      this.started = performance.now(); this.setState('recording');
      this.timer = setInterval(() => { if (this.elapsed() >= maxDurationMs) { this.limit = true; this.autoStop(); } }, 250);
      return true;
    } catch (error) {
      clearInterval(this.timer);
      for (const recorder of this.recorders) { recorder.onstop = null; recorder.ondataavailable = null; recorder.onerror = null; if (recorder.state !== 'inactive') recorder.stop(); }
      await this.pending;
      this.stopStreams();
      if (this.id) {
        try {
          const discarded = await this.api.discardRecording(this.id);
          if (!discarded.ok) console.error('[EasyShot:record-discard]', discarded.error);
        } catch (cleanup) { console.error('[EasyShot:record-discard]', cleanup); }
      }
      try {
        const ended = await this.api.endRecordingCapture();
        if (!ended.ok) console.error('[EasyShot:record-end]', ended.error);
      } catch (cleanup) { console.error('[EasyShot:record-end]', cleanup); }
      this.setState('finished');
      this.rejectStop?.(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }
  pause(): void {
    if (this.state !== 'recording') return;
    if (this.project) {
      const boundaries: RecordingProjectEvent[] = [], at = Math.round(this.elapsed()), setup = this.project.setup;
      if (setup.cursorCapture || (setup.effects.clicks && setup.effects.clickAppearance)) boundaries.push({ at, type: 'pointer-leave' });
      if (setup.effects.shortcuts && setup.effects.shortcutAppearance) boundaries.push({ at, type: 'pause' });
      if (this.project.events.length + boundaries.length > MAX_RECORDING_EVENTS) throw new Error(t('录屏事件达到上限，无法添加暂停边界，请停止录制'));
      this.project.events.push(...boundaries);
    }
    this.accumulated = this.elapsed(); this.recorders.forEach(recorder => recorder.pause()); this.setState('paused');
  }
  resume(): void {
    if (this.state !== 'paused') return;
    this.recorders.forEach(recorder => recorder.resume()); this.started = performance.now(); this.setState('recording');
  }
  stop(): Promise<RecordingClip> {
    if (!this.stopped || !this.recorders.length) return Promise.reject(new Error(t('尚未开始录制')));
    if (this.state === 'recording' || this.state === 'paused') {
      this.accumulated = this.elapsed(); this.setState('finishing'); clearInterval(this.timer);
      this.recorders.forEach(recorder => { if (recorder.state !== 'inactive') recorder.stop(); });
    }
    return this.stopped;
  }
  private autoStop(): void {
    if (this.autoStopping || this.state === 'finishing' || this.state === 'finished') return;
    this.autoStopping = true;
    void this.stop().catch(error => this.failed(error instanceof Error ? error : new Error(String(error))));
  }
  private stopStreams(): void {
    for (const { track, ended } of this.trackListeners) track.removeEventListener('ended', ended);
    this.trackListeners = [];
    for (const track of new Set(this.streams.flatMap(stream => stream.getTracks()))) track.stop();
  }
  private async finalize(): Promise<void> {
    if (this.finalizing) return;
    this.finalizing = true;
    try {
      await this.pending;
      this.stopStreams();
      unwrap(await this.api.endRecordingCapture());
      if (this.failure) throw this.failure;
      const duration = Math.max(1, Math.round(this.accumulated));
      const clip = unwrap(await (this.project ? this.api.finishRecordingProject(this.id!, duration, this.project.events) : this.api.finishRecording(this.id!, duration)));
      this.setState('finished'); this.resolveStop!(clip); this.completed(clip, this.limit);
    } catch (error) {
      this.setState('finished');
      let interrupted: Result<void>;
      try { interrupted = await this.api.interruptRecording(this.id!); }
      catch (cleanup) { interrupted = { ok: false, error: cleanup instanceof Error ? cleanup.message : String(cleanup) }; }
      const message = error instanceof Error ? error.message : String(error);
      const failure = new Error(interrupted.ok ? message : t('{previous}；{next}', { previous: message, next: t('关闭录制分块失败：{error}', { error: interrupted.error }) }));
      this.rejectStop!(failure);
    }
  }
}

export async function acquireRecordingStream(systemAudio: boolean, microphone: boolean, camera = false, fps = 30, options: { cameraOnly?: boolean; deviceId?: string; audioEnded?: (error: Error) => void } = {}): Promise<{ stream: MediaStream; camera?: MediaStream; dispose: () => Promise<void> }> {
  const streams: MediaStream[] = [];
  let audioContext: AudioContext | undefined;
  try {
    if (options.cameraOnly && systemAudio) throw new Error(t('仅摄像头模式不支持系统音频'));
    const desktop = options.cameraOnly ? undefined : await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: fps, max: fps } }, audio: systemAudio });
    if (desktop) streams.push(desktop);
    if (systemAudio && !desktop?.getAudioTracks().length) throw new Error(t('未能取得系统音频轨道，请检查系统权限或关闭系统音频后重试'));
    if (microphone) streams.push(await navigator.mediaDevices.getUserMedia({ audio: true, video: false }));
    const audio = streams.flatMap(stream => stream.getAudioTracks());
    if (microphone && !streams[streams.length - 1].getAudioTracks().length) throw new Error(t('未能取得麦克风音轨'));
    let cameraStream: MediaStream | undefined;
    if (camera || options.cameraOnly) {
      cameraStream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: fps, max: fps },
        ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}) }, audio: false });
      streams.push(cameraStream);
      if (!cameraStream.getVideoTracks().length) throw new Error(t('未能取得摄像头画面'));
    }
    const primary = desktop ?? cameraStream;
    if (!primary?.getVideoTracks().length) throw new Error(t('未能取得录制画面'));
    if ([...audio, ...primary.getVideoTracks(), ...(cameraStream?.getVideoTracks() ?? [])].some(track => track.readyState !== 'live')) {
      throw new Error(t('录制音视频来源已停止，请重新准备'));
    }
    let mixed: MediaStream;
    if (audio.length > 1) {
      audioContext = new AudioContext();
      const output = audioContext.createMediaStreamDestination();
      for (const track of audio) {
        const gain = audioContext.createGain(); gain.gain.value = 1 / audio.length;
        audioContext.createMediaStreamSource(new MediaStream([track])).connect(gain).connect(output);
      }
      await audioContext.resume();
      mixed = new MediaStream([...primary.getVideoTracks(), ...output.stream.getAudioTracks()]);
    } else mixed = new MediaStream([...primary.getVideoTracks(), ...audio]);
    let disposal: Promise<void> | undefined;
    let ended = false;
    const onAudioEnded = () => {
      if (ended || disposal) return;
      ended = true;
      // A mixer's destination can remain live after an input device disappears.
      // Forward the input loss to sessions listening to that destination.
      if (audio.length > 1) for (const track of mixed.getAudioTracks()) track.dispatchEvent(new Event('ended'));
      options.audioEnded?.(new Error(t('录制音频来源已停止，录制将结束并保留已录内容')));
    };
    for (const track of audio) track.addEventListener('ended', onAudioEnded, { once: true });
    return { stream: mixed, camera: options.cameraOnly ? undefined : cameraStream, dispose: () => disposal ??= (async () => {
      for (const track of audio) track.removeEventListener('ended', onAudioEnded);
      mixed.getTracks().forEach(track => track.stop());
      streams.forEach(stream => stream.getTracks().forEach(track => track.stop()));
      if (audioContext && audioContext.state !== 'closed') await audioContext.close();
    })() };
  } catch (error) {
    streams.forEach(stream => stream.getTracks().forEach(track => track.stop()));
    if (audioContext && audioContext.state !== 'closed') {
      try { await audioContext.close(); } catch (cleanup) { console.error('[EasyShot:audio-cleanup]', cleanup); }
    }
    throw error;
  }
}
