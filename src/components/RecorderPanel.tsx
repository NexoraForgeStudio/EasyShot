import { useEffect, useRef, useState } from 'react';
import { FeatureDialog } from './FeatureDialog';
import { PermissionHelp, PermissionSummary } from './PermissionHelp';
import { RecordingStudio } from './RecordingStudio';
import { acquireRecordingStream, RecordingSession } from '../recorder';
import { composeRecording } from '../recording-compositor';
import { cleanRecordingScreen, recordingCameraMonitor } from '../recording-preview';
import type { RecordingState } from '../recorder';
import type { AudioCapabilities, CaptureSource, RecordingClip, RecordingEffects, RecordingInput, RecordingOutputFormat, RecordingPreferences, RecordingProjectEvent, RecordingRegion, RecordingTargetMode, RecordingVideo, Result } from '../shared/model';
import { MAX_RECORDING_MS } from '../shared/media';
import { parseRecordingVideo } from '../shared/recording-video';
import { MAX_PROJECT_BYTES, MAX_RECORDING_EVENTS } from '../shared/recording-project';
import { defaultRecordingClickAppearance, parseRecordingClickAppearance } from '../shared/recording-click';
import { parseRecordingShortcutAppearance } from '../shared/recording-shortcut';
import { parseRecordingCameraShape } from '../shared/recording-camera';
import { defaultRecordingPreferences, isDefaultShortcutAppearance } from '../shared/recording-preferences';
import { t } from '../shared/messages';
import type { RecordingQuality } from '../shared/model';

function unwrap<T>(result: Result<T>): T { if (!result.ok) throw new Error(result.error); return result.value; }
function combine(previous: string, next: string) { return previous ? t('{previous}；{next}', { previous, next }) : next; }
type SelectionOverride = { source: CaptureSource; range: 'source' | 'region'; region?: RecordingRegion };

export function RecorderPanel({ close, openRequest, onOpenHandled, recordRequest, onRecordHandled, quickRequest, onQuickHandled }: { close: () => void; openRequest?: { clip: RecordingClip; token: string }; onOpenHandled: () => void; recordRequest?: string; onRecordHandled: () => void; quickRequest?: { mode: RecordingTargetMode; target?: import('../shared/model').RecordingTarget; token: string }; onQuickHandled: () => void }) {
  const [source, setSource] = useState<CaptureSource>();
  const [cameraOnly, setCameraOnly] = useState(false);
  const [stopMotion, setStopMotion] = useState(false), [stopMotionInterval, setStopMotionInterval] = useState(500);
  const [cameraDevice, setCameraDevice] = useState('');
  const [capabilities, setCapabilities] = useState<AudioCapabilities>();
  const [microphone, setMicrophone] = useState(false);
  const [systemAudio, setSystemAudio] = useState(false);
  const [range, setRange] = useState<'source' | 'region'>('source');
  const [region, setRegion] = useState<RecordingRegion>();
  const [sizeMode, setSizeMode] = useState<'native' | 'width'>('native');
  const [outputWidth, setOutputWidth] = useState(1920);
  const [fps, setFps] = useState<RecordingVideo['fps']>(30);
  const [quality, setQuality] = useState<RecordingQuality>();
  const [output, setOutput] = useState<RecordingOutputFormat>('video');
  const [annotations, setAnnotations] = useState(false);
  const [dimOutsideSelection, setDimOutsideSelection] = useState(false);
  const [effects, setEffects] = useState<RecordingEffects>({ camera:false,cameraCorner:'right',clicks:false,shortcuts:false,zoom:false,clickAppearance:defaultRecordingClickAppearance() });
  const [showCameraMonitor, setShowCameraMonitor] = useState(true);
  const [previewReady, setPreviewReady] = useState(false);
  const [retainRaw, setRetainRaw] = useState(false);
  const [independentCursor, setIndependentCursor] = useState(false);
  const cursorAvailable = !!capabilities?.independentCursor && !cameraOnly && source?.kind === 'screen';
  useEffect(() => { if (!cursorAvailable) setIndependentCursor(false); }, [cursorAvailable]);
  const [studioDirty, setStudioDirty] = useState(false);
  const [state, setState] = useState<RecordingState | 'idle'>('idle');
  const [clips, setClips] = useState<RecordingClip[]>([]);
  const [interrupted, setInterrupted] = useState(0);
  const [pendingDeletions, setPendingDeletions] = useState(0);
  const [brief,setBrief]=useState<{id:string;text:string}>();
  const [preview, setPreview] = useState<RecordingClip>();
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState(false);
  const [quickActive, setQuickActive] = useState(false);
  const [quickSelection, setQuickSelection] = useState<SelectionOverride>();
  const [preferencesReady, setPreferencesReady] = useState(false);
  const session = useRef<RecordingSession | undefined>(undefined);
  const dispose = useRef<(() => Promise<void>) | undefined>(undefined);
  const disposal = useRef<Promise<void> | undefined>(undefined);
  const live = useRef<HTMLVideoElement>(null);
  const pushInput = useRef<((event: RecordingInput) => void) | undefined>(undefined);
  const pushAnnotation = useRef<((event: import('../shared/model').RecordingAnnotationInput) => void) | undefined>(undefined);
  const clearEffects = useRef<(() => void) | undefined>(undefined);
  const inputFailure = useRef<Error | undefined>(undefined);
  const independentInputRequired = useRef(false);
  const [inputUnavailable, setInputUnavailable] = useState(false);
  const summary = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!preview || !message) return;
    const timer = setTimeout(() => setMessage(''), 8000);
    return () => clearTimeout(timer);
  }, [preview, message]);
  const desktopActive = useRef(false);
  const cancelStarting = useRef(false);
  const restarting = useRef(false);
  const cancelling = useRef(false);
  const restartHandler = useRef<() => Promise<void>>(async () => undefined);
  const cancelHandler = useRef<() => Promise<void>>(async () => undefined);
  const outputRef = useRef(output);
  const annotationsRef = useRef(annotations);
  const dimOutsideSelectionRef = useRef(dimOutsideSelection);
  outputRef.current = output;
  annotationsRef.current = annotations;
  dimOutsideSelectionRef.current = dimOutsideSelection;
  const prepared = useRef<{ stream: MediaStream; editable?: Parameters<RecordingSession['start']>[1]; cameraRatio?: number } | undefined>(undefined);
  const active = !['idle', 'finished'].includes(state);
  const returningToToolbar = useRef(false);
  useEffect(() => {
    if (preview || active || working || quickActive || !preferencesReady || quickRequest || openRequest || returningToToolbar.current) return;
    returningToToolbar.current = true;
    void window.easyshot.openRecordingToolbar(error || undefined).then(unwrap).then(close).catch(cause => {
      returningToToolbar.current = false;
      setError(cause instanceof Error ? cause.message : String(cause));
    });
  }, [preview, active, working, quickActive, preferencesReady, quickRequest, openRequest, error]);
  const activeRef = useRef(active);
  activeRef.current = active || working || previewReady || studioDirty;
  const preferencesDefaults = defaultRecordingPreferences();
  function applyPreferences(saved: RecordingPreferences) {
    setMicrophone(saved.microphone); setSystemAudio(saved.systemAudio); setShowCameraMonitor(saved.showCameraMonitor);
    setSizeMode(saved.sizeMode); setOutputWidth(saved.outputWidth); setFps(saved.fps); setQuality(saved.quality);
    setOutput(saved.output); setAnnotations(saved.annotations); setDimOutsideSelection(saved.dimOutsideSelection);
    setStopMotionInterval(saved.stopMotionInterval); setStopMotion(saved.stopMotion);
    setEffects({ camera: saved.camera, cameraCorner: saved.cameraCorner, clicks: saved.clicks, shortcuts: saved.shortcuts, zoom: saved.zoom,
      clickAppearance: saved.clickAppearance,
      ...(saved.cameraShape === preferencesDefaults.cameraShape ? {} : { cameraShape: saved.cameraShape }),
      ...(isDefaultShortcutAppearance(saved.shortcutAppearance) ? {} : { shortcutAppearance: saved.shortcutAppearance }) });
  }
  function canLeaveEdit() {
    if (!studioDirty) return true;
    if (!window.confirm(t('录屏编辑信息尚未保存，放弃这些修改？原始素材不会改变。'))) return false;
    if (preview) localStorage.removeItem('easyshot.timeline.' + preview.id);
    return true;
  }
  useEffect(() => {
    if (!openRequest) return;
    if (active || working || previewReady) setError(t('请先结束当前录制、预览准备或导出，再打开另一段录屏。'));
    else if (canLeaveEdit()) { setPreview(openRequest.clip); setMessage(t(openRequest.clip.compound ? '已打开合并录屏；成员素材未复制，时间线后期编辑需另行导出。' : '已打开录屏；原始合成成片不包含时间线后期编辑。')); }
    onOpenHandled();
  }, [openRequest]);
  // Asking for the recorder again means a new setup, not the clip left open before the window hid.
  useEffect(() => {
    if (!recordRequest) return;
    onRecordHandled();
    if (active || working || previewReady || !preview) return;
    if (canLeaveEdit()) { setPreview(undefined); setStudioDirty(false); setState('idle'); setError(''); setMessage(''); }
  }, [recordRequest]);
  useEffect(() => {
    if (!quickRequest || !preferencesReady) return;
    onQuickHandled();
    if (active || working || previewReady) { setError(t('请先结束当前录制、预览准备或导出，再开始新的录制。')); return; }
    setQuickActive(true);
    void (async () => {
      setWorking(true); setError(''); setMessage('');
      try {
        const target = quickRequest.target ?? unwrap(await window.easyshot.selectRecordingTarget(quickRequest.mode));
        if (!target) { setQuickActive(false); close(); return; }
        const stored = unwrap(await window.easyshot.recordingPreferences());
        applyPreferences(stored);
        outputRef.current = stored.output;
        annotationsRef.current = stored.annotations;
        dimOutsideSelectionRef.current = stored.dimOutsideSelection;
        setOutput(stored.output);
        setAnnotations(stored.annotations);
        setDimOutsideSelection(stored.dimOutsideSelection);
        setCameraDevice(target.session?.cameraDevice ?? '');
        setRetainRaw(target.session?.retainRaw === true);
        setIndependentCursor(target.session?.independentCursor === true);
        setSource(target.source); setRegion(target.region); setRange(target.region ? 'region' : 'source'); setCameraOnly(target.session?.cameraOnly === true);
        setQuickSelection({ source: target.source, range: target.region ? 'region' : 'source', region: target.region });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setError(value => value || message);
        setQuickActive(false);
        try { unwrap(await window.easyshot.revealMainWindow()); } catch { /* The tray menu can still reopen the main window. */ }
      } finally { setWorking(false); }
    })();
  }, [quickRequest, preferencesReady]);
  useEffect(() => {
    if (!quickSelection) return;
    setQuickSelection(undefined);
    setWorking(true);
    void start(quickSelection).finally(() => { setWorking(false); setQuickActive(false); });
  }, [quickSelection]);

  async function refresh() {
    const [list, pending, deleting] = await Promise.all([window.easyshot.recordings(), window.easyshot.interruptedRecordings(), window.easyshot.pendingRecordingDeletions()]);
    setClips(unwrap(list)); setInterrupted(unwrap(pending));setPendingDeletions(unwrap(deleting));
  }
  useEffect(() => {
    Promise.all([window.easyshot.audioCapabilities(), refresh()]).then(([result]) => setCapabilities(unwrap(result))).catch(error => setError(String(error)));
    window.easyshot.recordingPreferences()
      .then(result => { if (result.ok) applyPreferences(result.value); setPreferencesReady(true); })
      .catch(() => setPreferencesReady(true));
    const timer = setInterval(() => setElapsed(session.current?.elapsed() ?? 0), 200);
    const unload = (event: BeforeUnloadEvent) => { if (activeRef.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', unload);
    return () => { clearInterval(timer); window.removeEventListener('beforeunload', unload); };
  }, []);
  useEffect(() => window.easyshot.onRecordingsChanged(() => {
    refresh().catch(error => setError(String(error)));
  }), []);
  useEffect(() => { if (error) summary.current?.focus(); }, [error]);
  useEffect(() => { if (previewReady) live.current?.scrollIntoView({ block: 'nearest' }); }, [previewReady]);
  async function restoreDesktop() {
    desktopActive.current = false;
    try { unwrap(await window.easyshot.endRecordingDesktop()); }
    catch (error) { setError(value => combine(value, t('恢复录制窗口失败：{error}', { error: String(error) }))); }
  }
  useEffect(() => window.easyshot.onRecordingControl(action => {
    try {
      if (action === 'pause') session.current?.pause();
      else if (action === 'resume') session.current?.resume();
      else if (action === 'restart') void restartHandler.current();
      else if (action === 'cancel') void cancelHandler.current();
      else if (action === 'stop') {
        if (!session.current || session.current.state === 'finished' || session.current.state === 'starting') cancelStarting.current = true;
        else void stop();
      }
    } catch (error) { setError(t('录制控制失败：{error}', { error: String(error) })); void restoreDesktop(); }
  }), []);
  useEffect(() => {
    if (!desktopActive.current || state === 'idle' || state === 'finished') return;
    window.easyshot.updateRecordingDesktop({ state: state === 'starting' ? 'preparing' : state, elapsedMs: Math.min(MAX_RECORDING_MS, elapsed), inputUnavailable })
      .then(unwrap).catch(error => { setError(t('更新录制状态失败：{error}', { error: String(error) })); void restoreDesktop(); });
  }, [state, elapsed, inputUnavailable]);
  useEffect(() => window.easyshot.onRecordingInput(event => {
    if (event.type === 'error' || event.type === 'fault') {
      if (event.type === 'error' && !independentInputRequired.current) {
        setInputUnavailable(true); setError(t('输入增强不可用，录制仍在继续。')); clearEffects.current?.();
        return;
      }
      inputFailure.current=new Error(event.error);
      setError(event.error);
      if(session.current?.state==='recording'||session.current?.state==='paused') void session.current.stop().catch(error=>setError(String(error)));
      else if (prepared.current) void closePreview();
    } else if (session.current?.state === 'recording') {
      try { pushInput.current?.(event); }
      catch (error) {
        setError(error instanceof Error ? error.message : String(error));
        void session.current.stop().catch(error => setError(String(error)));
      }
    }
  }), []);
  useEffect(() => window.easyshot.onRecordingAnnotation(input => {
    if (session.current?.state !== 'recording' && session.current?.state !== 'paused') return;
    try { pushAnnotation.current?.(input); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  }), []);
  async function prepareMedia(clean: boolean, override?: SelectionOverride) {
      const sel = override ?? { source, range, region }, onlyCamera = cameraOnly;
      const video = parseRecordingVideo({ fps: onlyCamera && stopMotion ? 15 : fps, ...(sizeMode === 'width' ? { width: outputWidth } : {}), ...(quality === undefined ? {} : { quality }) });
      if (!onlyCamera && sel.range === 'region' && (!sel.region || sel.region.sourceId !== sel.source?.id)) throw new Error(t('请先选择当前屏幕的录屏区域'));
      const selection = !onlyCamera && sel.range === 'region' ? sel.region : undefined;
      const currentEffects: RecordingEffects = onlyCamera ? { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } : effects;
      if (currentEffects.clickAppearance !== undefined) parseRecordingClickAppearance(currentEffects.clickAppearance);
      if (currentEffects.shortcutAppearance !== undefined) parseRecordingShortcutAppearance(currentEffects.shortcutAppearance);
      if (currentEffects.cameraShape !== undefined) parseRecordingCameraShape(currentEffects.cameraShape);
      const sourceId = onlyCamera ? 'camera:only' : sel.source?.id;
      if (!sourceId) throw new Error(t('请先选择录制来源'));
      const acquired = await acquireRecordingStream(!onlyCamera && systemAudio, microphone, effects.camera, video.fps, {
        cameraOnly: onlyCamera, deviceId: cameraDevice,
        audioEnded: error => {
          if (session.current?.state === 'finishing' || session.current?.state === 'finished') { setError(error.message); return; }
          inputFailure.current = error;
          if (session.current?.state === 'recording' || session.current?.state === 'paused') void stop().finally(() => setError(error.message));
          else void closePreview().finally(() => setError(error.message));
        },
      });
      dispose.current = acquired.dispose;
      let stream = acquired.stream;
      let sampleTimer: number | undefined;
      let sampleVideo: HTMLVideoElement | undefined;
      let sampleStream: MediaStream | undefined;
      if (onlyCamera && stopMotion) {
        sampleVideo = document.createElement('video');
        sampleVideo.muted = true; sampleVideo.playsInline = true; sampleVideo.srcObject = acquired.stream;
        try {
          await sampleVideo.play();
          const canvas = document.createElement('canvas');
          canvas.width = sampleVideo.videoWidth || 640; canvas.height = sampleVideo.videoHeight || 360;
          const context = canvas.getContext('2d');
          if (!context) throw new Error(t('无法创建定格动画画布'));
          const draw = () => context.drawImage(sampleVideo!, 0, 0, canvas.width, canvas.height);
          draw(); sampleTimer = window.setInterval(draw, Math.max(100, Math.min(10000, stopMotionInterval)));
          sampleStream = canvas.captureStream(15);
          stream = new MediaStream([...sampleStream.getVideoTracks(), ...acquired.stream.getAudioTracks()]);
        } catch (error) { window.clearInterval(sampleTimer); sampleVideo.pause(); sampleVideo.srcObject = null; sampleStream?.getTracks().forEach(track => track.stop()); await acquired.dispose(); throw error; }
      }
      let screen: Awaited<ReturnType<typeof cleanRecordingScreen>> | undefined;
      let camera: Awaited<ReturnType<typeof recordingCameraMonitor>> | undefined;
      let composed: Awaited<ReturnType<typeof composeRecording>> | undefined;
      let release: Promise<void> | undefined;
      dispose.current = () => release ??= (async () => {
        window.clearInterval(sampleTimer); sampleVideo?.pause();
        if (sampleVideo) sampleVideo.srcObject = null;
        sampleStream?.getTracks().forEach(track => track.stop());
        camera?.dispose(); composed?.dispose(); screen?.dispose(); pushInput.current = undefined; pushAnnotation.current = undefined; clearEffects.current = undefined; prepared.current = undefined;
        try { unwrap(await window.easyshot.stopInputCapture()); }
        finally { await acquired.dispose(); }
      })();
      if ((clean || independentCursor) && !onlyCamera && sel.source?.kind === 'screen') {
        screen = await cleanRecordingScreen(sourceId, video.fps, error => {
          if (session.current?.state === 'finishing' || session.current?.state === 'finished') return;
          inputFailure.current = error; setError(error.message);
          if (session.current?.state === 'recording' || session.current?.state === 'paused') void stop().finally(() => setError(error.message));
          else if (prepared.current) void closePreview();
        }, independentCursor);
        stream = new MediaStream([...screen.stream.getVideoTracks(), ...acquired.stream.getAudioTracks()]);
      }
      let editable: Parameters<RecordingSession['start']>[1];
      {
        const composition = await composeRecording(stream,acquired.camera,currentEffects,error=>setError(error.message),video,selection,retainRaw,independentCursor);
        composed = composition;
        clearEffects.current = composition.clearEffects;
        pushAnnotation.current = composition.annotate;
        const events: RecordingProjectEvent[] = [];
        let lastPointer = -Infinity, eventBytes = 0;
        pushInput.current = event => {
          const at = Math.round(session.current?.elapsed() ?? 0);
          const mapped = composition.push(event, at);
          if (!retainRaw || !mapped || (mapped.type === 'pointer' && at - lastPointer < (independentCursor ? 30 : 100))) return;
          const bytes = new TextEncoder().encode(JSON.stringify(mapped)).length + 1;
          if (events.length >= MAX_RECORDING_EVENTS || eventBytes + bytes > MAX_PROJECT_BYTES - 16384) throw new Error(t('录屏事件元数据达到上限，已停止录制并保留此前素材'));
          events.push(mapped);eventBytes += bytes;
          if (mapped.type === 'pointer') lastPointer = at;
        };
        if (retainRaw) {
          if (!composition.rawStream) throw new Error(t('无法创建独立屏幕素材'));
          editable = { setup: { width: composition.width, height: composition.height, fps: video.fps, effects: currentEffects,
            ...(quality === undefined ? {} : { quality }), ...(independentCursor ? { cursorCapture: 'independent' } : {}) }, screen: composition.rawStream, camera: acquired.camera, events };
        }
        stream = composition.stream;
      }
      if (!onlyCamera && acquired.camera && showCameraMonitor) {
        camera = await recordingCameraMonitor(acquired.camera, () => desktopActive.current && session.current?.state !== 'finishing' && session.current?.state !== 'finished', error => {
          if (session.current?.state === 'finishing' || session.current?.state === 'finished') return;
          void stop().finally(() => setError(t('人像监看失败：{error}', { error: error.message })));
        });
      }
      prepared.current = { stream, editable, cameraRatio: camera?.ratio };
      if (live.current) live.current.srcObject = stream;
  }
  async function authorize(override?: SelectionOverride) {
    const sel = override ?? { source, range, region }, onlyCamera = cameraOnly;
    if (independentCursor && (!cursorAvailable || !retainRaw)) throw new Error(t('独立光标需要受支持的屏幕来源并保留可编辑素材'));
    const sourceId = onlyCamera ? 'camera:only' : sel.source?.id;
    if (!sourceId) throw new Error(t('请先选择录制来源'));
    const video = parseRecordingVideo({ fps, ...(sizeMode === 'width' ? { width: outputWidth } : {}) });
    unwrap(await window.easyshot.prepareRecording({ sourceId, microphone, systemAudio: !onlyCamera && systemAudio, camera: onlyCamera || effects.camera, cameraOnly: onlyCamera, video, region: !onlyCamera && sel.range === 'region' ? sel.region : undefined }));
    return sourceId;
  }
  async function closePreview() {
    setWorking(true);
    try {
      try { await dispose.current?.(); }
      catch (error) { setError(value => combine(value, t('清理预览资源失败：{error}', { error: String(error) }))); }
      finally {
        dispose.current = undefined; prepared.current = undefined;
        if (live.current) live.current.srcObject = null;
        setPreviewReady(false); setState('idle');
      }
      unwrap(await window.easyshot.endRecordingCapture());
    } catch (error) { setError(value => combine(value, t('关闭预览失败：{error}', { error: String(error) }))); }
    finally { setWorking(false); }
  }
  async function start(override?: SelectionOverride) {
    const sel = override ?? { source, range, region }, onlyCamera = cameraOnly;
    if (!sel.source && !onlyCamera) return;
    setError(''); setMessage(''); setState('starting'); setPreview(undefined);
    cancelStarting.current = false; session.current = undefined; setElapsed(0); inputFailure.current = undefined;
    independentInputRequired.current = independentCursor; setInputUnavailable(false);
    try {
      const sourceId = prepared.current ? (onlyCamera ? 'camera:only' : sel.source!.id) : await authorize(override);
      if (!prepared.current && !onlyCamera && effects.camera && showCameraMonitor) await prepareMedia(true, override);
      if (!unwrap(await window.easyshot.beginRecordingDesktop(sourceId, annotationsRef.current, dimOutsideSelectionRef.current && sel.range === 'region'))) {
        await closePreview(); await restoreDesktop(); return;
      }
      desktopActive.current = true;
      if (!prepared.current) await prepareMedia(false, override);
      if (!onlyCamera && (independentCursor || effects.clicks || effects.shortcuts || effects.zoom) && !cancelStarting.current) {
        const input = await window.easyshot.startInputCapture(sourceId);
        if (!input.ok) {
          if (independentCursor) throw new Error(input.error);
          setInputUnavailable(true); setError(t('输入增强不可用，录制仍在继续。'));
        }
      }
      if (cancelStarting.current) { await closePreview(); await restoreDesktop(); return; }
      const ready = prepared.current;
      if (!ready) throw new Error(t('录制预览已结束，请重新准备'));
      if (ready.cameraRatio) unwrap(await window.easyshot.showRecordingCamera(effects.cameraCorner, ready.cameraRatio));
      setPreviewReady(false);
      const release = dispose.current;
      const releaseResources = () => {
        setWorking(true);
        disposal.current = (release?.() ?? Promise.resolve()).catch(error => setError(value => combine(value, t('释放音视频资源失败：{error}', { error: String(error) }))))
          .finally(() => { dispose.current = undefined; setWorking(false);disposal.current = undefined; });
      };
      const current = new RecordingSession(window.easyshot, next => { if (next === 'paused') clearEffects.current?.(); setState(next); }, (clip, limit) => {
        releaseResources();
        if (restarting.current) {
          setMessage(t('当前片段已停止，正在重新开始录制…'));
          return;
        }
        if (cancelling.current) {
          setMessage(t('正在取消录制…'));
          return;
        }
        void restoreDesktop();
        if (outputRef.current === 'gif') {
          setPreview(clip);
          setState('finished'); setMessage(t('正在生成 GIF…'));
          void window.easyshot.createRecordingGif(clip.id, quality).then(result => {
            if (!result.ok) {
              setError(t('生成 GIF 失败：{error}', { error: result.error }));
              return;
            }
            setMessage(t('GIF 已保存：{path}', { path: result.value }));
          }).catch(error => {
            setError(t('生成 GIF 失败：{error}', { error: String(error) }));
          }).finally(() => void refresh().catch(error => setError(String(error))));
          return;
        }
        setPreview(clip); setMessage(limit ? t('已达到 30 分钟或 1 GB 上限，录制自动停止，视频已保留。') : '');
        if (clip.quickAccessError) setError(clip.quickAccessError);
        void refresh().catch(error => setError(String(error)));
      }, error => {
        setError(error.message);
        releaseResources();
        void restoreDesktop();
        void refresh().catch(error => setError(value => combine(value, t('刷新中断录制状态失败：{error}', { error: String(error) }))));
      });
      if(inputFailure.current) throw inputFailure.current;
      session.current = current;
      if (!await current.start(ready.stream, ready.editable, () => cancelStarting.current, quality, outputRef.current === 'gif' ? 60_000 : undefined)) {
        await closePreview(); await restoreDesktop(); return;
      }
      if(inputFailure.current) { await current.stop();throw inputFailure.current; }
    } catch (error) {
      setError(t('录制启动失败：{error}', { error: error instanceof Error ? error.message : String(error) }));
      setState('idle');
      setPreviewReady(false);
      if (dispose.current) {
        try { await dispose.current(); } catch(cleanupError) { setError(value => combine(value, t('清理音视频资源失败：{error}', { error: String(cleanupError) }))); }
      }
      const result = await window.easyshot.endRecordingCapture();
      if (!result.ok) setError(value => combine(value, t('清理录制授权失败：{error}', { error: result.error })));
      await restoreDesktop();
    }
  }
  async function stop() {
    setError('');setWorking(true);
    try { await session.current?.stop();await disposal.current; }
    catch (error) {
      setError(t('录制写入失败：{error}。未完成分块保留在本地录制目录。', { error: String(error) }));
      try { await dispose.current?.(); } catch(cleanupError) { setError(value => combine(value, t('清理音视频资源失败：{error}', { error: String(cleanupError) }))); }
      try { await refresh(); } catch(refreshError) { setError(value => combine(value, t('刷新中断录制状态失败：{error}', { error: String(refreshError) }))); }
    }
    finally { await restoreDesktop(); setWorking(false); }
  }
  async function restartRecording() {
    if (restarting.current || !session.current || !['recording', 'paused'].includes(session.current.state)) return;
    restarting.current = true; setWorking(true); setError(''); setMessage(t('正在重新录制…'));
    try {
      const clip = await session.current.stop();
      await disposal.current;
      await restoreDesktop();
      unwrap(await window.easyshot.deleteRecording(clip.id));
      await refresh();
      restarting.current = false;
      await start();
    } catch (error) {
      setError(t('重新录制失败：{error}', { error: error instanceof Error ? error.message : String(error) }));
      setState('idle');
    } finally {
      restarting.current = false;
      setWorking(false);
    }
  }
  restartHandler.current = restartRecording;
  async function cancelRecording() {
    if (cancelling.current || !session.current || !['recording', 'paused'].includes(session.current.state)) return;
    cancelling.current = true; setWorking(true); setError(''); setMessage(t('正在取消录制…'));
    try {
      const clip = await session.current.stop();
      await disposal.current;
      await restoreDesktop();
      unwrap(await window.easyshot.deleteRecording(clip.id));
      await refresh();
      session.current = undefined;
      setState('idle');
      setMessage(t('录制已取消，未保留当前片段。'));
    } catch (error) {
      setError(t('取消录制失败：{error}', { error: error instanceof Error ? error.message : String(error) }));
      // A finish that fails (a take shorter than the encoder needs yields no WebM header) used to leave this panel
      // still 'recording', which kept the transport bar up in Saving: endRecordingDesktop stayed uncalled, so the
      // recorder kept the desktop and refused to re-arm the toolbar. The take is gone either way, so the desktop has
      // to be released exactly as a successful discard releases it.
      try { await dispose.current?.(); } catch (cleanupError) { setError(value => combine(value, t('清理音视频资源失败：{error}', { error: String(cleanupError) }))); }
      await restoreDesktop();
      session.current = undefined;
      setState('idle');
      await refresh();
    } finally {
      cancelling.current = false;
      setWorking(false);
    }
  }
  cancelHandler.current = cancelRecording;
  useEffect(() => {
    if (!preview || !message || working) return;
    const timer = window.setTimeout(() => setMessage(''), 3200);
    return () => window.clearTimeout(timer);
  }, [preview, message, working]);
  const notices = <>
    {error && <p className="feature-error" role="alert" tabIndex={-1} ref={summary}><PermissionSummary error={error} /><PermissionHelp key={error} error={error} compact disabled={working} /></p>}
    {message && <p className="feature-success" role="status">{message}</p>}
  </>;
  // A take driven from the desktop bar has no clip open yet, and the redesign made that case render only the hidden capture
  // element — which silently swallowed every notice the recorder writes, including the reason an acquisition failed
  // after the bar had already closed itself.
  if (!preview) return <>{notices}<video hidden ref={live} autoPlay muted playsInline aria-hidden="true" /></>;
  return <FeatureDialog title={t('录屏')} close={() => { if (canLeaveEdit()) close(); }} preventClose={active || working || previewReady} full={!!preview}>
    <div className="feature-content recorder-panel recording-editor-page" data-recording-output={output}>
      {preview && (error || message) && <div className="recorder-preview-notices">{notices}</div>}
      {preview && <RecordingStudio clearBrief={()=>setBrief(undefined)} initialBrief={brief?.id===preview.id?brief.text:undefined} key={preview.id} clip={preview} clips={clips} interrupted={interrupted} pendingDeletions={pendingDeletions} disabled={working} onBusy={setWorking} onDirty={setStudioDirty} onRefresh={refresh}
        onSelectClip={(value,text) => { setBrief(text?{id:value.id,text}:undefined);setPreview(value); setStudioDirty(false); setMessage(''); }}
        onNew={() => { if (canLeaveEdit()) { setPreview(undefined); setState('idle'); setError(''); setMessage(''); setWorking(false); } }}
        onClose={() => { if (canLeaveEdit()) close(); }} />}
    </div>
  </FeatureDialog>;
}
