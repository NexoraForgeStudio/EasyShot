import { StudioTooltips } from './StudioTooltips';
import { drawRecordingTextSprite, recordingTextSpriteSpec, applyRecordingTextStyle, defaultRecordingTextLayer, isSpeechCaption, MIN_RECORDING_TEXT_MS } from '../shared/recording-text';
import { TextT, Waveform, Shapes, SlidersHorizontal, Microphone } from '@phosphor-icons/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';
import { ArrowsIn, ArrowsOut, SkipBack, SkipForward, ArrowClockwise, ArrowLineLeft, ArrowLineRight, ArrowsLeftRight, ArrowsOutLineHorizontal, ArrowUpRight, ArrowUUpLeft, ArrowUUpRight, CaretDown, CaretLeft, CaretRight, CaretUp, Crop, Eye, FilmStrip, FlipHorizontal, FloppyDisk, Gauge, ImageSquare, Info, Magnet, MagnifyingGlassMinus, MagnifyingGlassPlus, Pause, Play, Plus, Scissors, SidebarSimple, SpeakerHigh, SpeakerSlash, Trash, VideoCamera, X } from '@phosphor-icons/react';
import type { RecordingAudioPart, RecordingClip, RecordingElementLayer, RecordingProject, RecordingQuality, RecordingSegment, RecordingTextLayer, RecordingTimeline, RecordingVideoOverlayAsset, RecordingVideoOverlayLayer, Result } from '../shared/model';
import { assertRecordingCompoundTimeline, assertRecordingReverseFits, defaultRecordingTimeline, moveRecordingSegment, parseRecordingTimeline, recordingOutputTime, recordingPlaybackSegments, recordingSegmentSpeed, recordingSpeedRangeBounds, removeRecordingSegment, setRecordingSpeedRange, snapTimelineTime, splitRecordingAudioPart, splitRecordingSegment, timelineDuration, timelineSourceTime, trimRecordingSegmentLeft, trimRecordingSegmentRight } from '../shared/recording-timeline';
import { defaultRecordingComposition, parseRecordingComposition, recordingCompositionLayout } from '../shared/recording-composition';
import { recordingZoomAdd, recordingZoomMove, recordingZoomResize, recordingZoomSpans } from '../shared/recording-zoom-lane';
import type { RecordingZoomSpan } from '../shared/recording-zoom-lane';
import { recordingPostSize } from '../shared/recording-post';
import { moveRecordingLayer, packRecordingLayerLanes, reorderRecordingLayers, trimRecordingLayer } from '../shared/recording-layer-timeline';
import { recordingThumbnails } from '../recording-thumbnails';
import { RecordingCompoundPlayer } from './RecordingCompoundPlayer';
import type { CompoundPlayerHandle } from './RecordingCompoundPlayer';
import { duckRanges } from '../shared/recording-duck';
import { RecordingTools } from './RecordingTools';
import { StudioTextInspector } from './StudioTextInspector';
import { StudioAssistant } from './StudioAssistant';
import { Sparkle } from '@phosphor-icons/react';
import { RecordingWaveform } from './RecordingWaveform';
import { RecordingPostControls } from './RecordingPostControls';
import { RecordingCompositionControls } from './RecordingCompositionControls';
import { RecordingZoomControls } from './RecordingZoomControls';
import { RecordingPictureControls } from './RecordingPictureControls';
import { RecordingLivePreview } from './RecordingLivePreview';
import { BrandMark } from './BrandMark';
import { TrackControls } from './RecordingTrackControls';
import { RecordingQualityControl } from './RecordingCustomizationControls';
import { t } from '../shared/messages';
import { formatDateTime } from '../shared/format';

function unwrap<T>(result: Result<T>): T { if (!result.ok) throw new Error(result.error);return result.value; }
function TimelineTicks({ duration }: { duration: number }) {
  const ruler = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(ruler.current!);
    return () => observer.disconnect();
  }, []);
  const minimumStep = duration * 78 / Math.max(width, 1);
  const step = [50, 100, 200, 250, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 1800000, 3600000]
    .find(value => value >= minimumStep) ?? Math.ceil(minimumStep / 3600000) * 3600000;
  const ticks: ReactNode[] = [];
  for (let at = 0; at < duration; at += step) {
    if (at && (duration - at) * width / duration < 45) break;
    const fraction = step < 1000 ? (at % 1000 / 1000).toFixed(step % 100 ? 2 : 1).slice(1) : '';
    ticks.push(<span key={at} style={{ left: `${at / duration * 100}%` }}>{clock(at)}{fraction}</span>);
  }
  return <div ref={ruler} className="timeline-ticks" aria-hidden="true"
    style={{ backgroundSize: `${step / duration * 20}% 5px` }}>{ticks}</div>;
}

function clock(ms: number) { return `${Math.floor(ms / 60000).toString().padStart(2, '0')}:${Math.floor(ms / 1000 % 60).toString().padStart(2, '0')}`; }
function seconds(ms: number) { return (ms / 1000).toFixed(3); }
function frameLabel(count: number) { return count > 1 ? t('{count} 条成员', { count }) : t('1 条成员'); }
function stableValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableValue).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stableValue(item)}`).join(',')}}`;
  return JSON.stringify(value);
}
function useScrollMore(ref: RefObject<HTMLDivElement | null>, open: boolean) {
  const [more, setMore] = useState(false);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const sync = () => setMore(node.scrollTop + node.clientHeight < node.scrollHeight - 1);
    sync();
    node.addEventListener('scroll', sync, { passive: true });
    const resize = new ResizeObserver(sync), content = node.firstElementChild;
    resize.observe(node);
    if (content) resize.observe(content);
    const mutations = new MutationObserver(sync);
    mutations.observe(node, { childList: true, subtree: true });
    return () => { node.removeEventListener('scroll', sync); resize.disconnect(); mutations.disconnect(); };
  }, [ref, open]);
  return more;
}

type StudioTab = 'voice' | 'text' | 'tools' | 'canvas' | 'zoom' | 'speed' | 'audio' | 'export';
interface EditorSnapshot { timeline?: RecordingTimeline; trimStart: number; trimEnd: number }
type LayerSelection = { kind: 'text' | 'element' | 'video'; id: string };
type LayerDrag = { kind: 'text' | 'element' | 'video'; id: string; mode: 'move' | 'start' | 'end'; x: number; width: number; start: number; end: number };
const MAX_EDITOR_HISTORY = 100;
const elementNames = {rectangle:'矩形',ellipse:'椭圆',triangle:'三角形',line:'直线',arrow:'箭头',speech:'对话气泡',emoji:'表情',image:'图片'} as const;
const elementSymbols = {rectangle:'▰',ellipse:'●',triangle:'▲',line:'╱',arrow:'➜',speech:'◩',emoji:'☺',image:'▧'} as const;
const tabIcons={canvas:ImageSquare,zoom:MagnifyingGlassPlus,speed:Gauge,tools:SlidersHorizontal,audio:Waveform,voice:Microphone};
const inspectorTabs = [
  ['canvas', '背景', '画幅、背景、裁剪与画面'],
  ['zoom', '缩放', '缩放区间、自动跟随与中心'],
  ['speed', '速度', '片段顺序、循环、倒放与速率'],
  ['tools', '工具', '画面、样式与声音工具'],
  ['audio', '音频', '声音处理'],
  ['voice','配音','文字转语音与离线克隆'],
] as const;

export function RecordingStudio({ clearBrief,initialBrief,clip, clips, interrupted, pendingDeletions, disabled, onBusy, onDirty, onRefresh, onSelectClip, onNew, onClose }: {
  clearBrief():void;initialBrief?:string;clip: RecordingClip; clips: RecordingClip[]; interrupted: number; pendingDeletions: number; disabled: boolean;
  onBusy: (busy: boolean) => void; onDirty: (dirty: boolean) => void;
  onRefresh: () => Promise<void>; onSelectClip: (clip: RecordingClip,brief?:string) => void; onNew: () => void; onClose: () => void;
}) {
  const [assistantMounted, setAssistantMounted] = useState(!!initialBrief);
  const [assistant, setAssistant] = useState(!!initialBrief);
  const [pendingBrief,setPendingBrief]=useState(initialBrief);
  const [recovery, setRecovery] = useState<RecordingTimeline>();
  const draftKey = 'easyshot.timeline.' + clip.id;
  const [guides, setGuides] = useState(true);
  const previousTab = useRef<StudioTab>('canvas');
  const [tab, setTab] = useState<StudioTab>('canvas');
  const [expanded, setExpanded] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [cropOpen, setCropOpen] = useState(false);
  const [project, setProject] = useState<RecordingProject>();
  const [loadingProject, setLoadingProject] = useState(true);
  const projectLoad = useRef<{ id: string; promise: Promise<RecordingProject | null> } | undefined>(undefined);
  const [speechChoice,setSpeechChoice]=useState<{id:string;lane:import('../shared/model').SpeechLane}>();
  const [audioCheck,setAudioCheck]=useState<{id:string;status:'present'|'missing'|'compound'|'unknown'}>();
  const needsAudioCheck=assistant||tab==='audio';
  useEffect(()=>{
    if(!needsAudioCheck||!project)return;
    const id=project.id;
    let stale=false;
    void window.easyshot.recordingSourceAudio(id).then(result=>{
      if(!stale)setAudioCheck({id,status:result.ok?result.value:'unknown'});
    });
    return ()=>{stale=true;};
  },[needsAudioCheck,project?.id]);
  const audioStatus=audioCheck?.id===clip.id?audioCheck.status:undefined;
  const speechSource:import('./SpeechSource').SpeechChoice={
    selected:speechChoice?.id===clip.id?speechChoice.lane:undefined,
    missing:project?.media?.hasAudio===false||audioStatus==='missing',
    choose:lane=>setSpeechChoice({id:clip.id,lane})
  };
  const audioHint=project?.sources||audioStatus==='compound'?t('请在单个原片中检测停顿'):
    project?.media?.hasAudio===false||audioStatus==='missing'?t('这段视频没有原声音轨'):
    !audioStatus?t('正在检查原声…'):'';
  const [projectAttempt, setProjectAttempt] = useState(0);
  const [timeline, setTimeline] = useState<RecordingTimeline>();
  const [selected, setSelected] = useState(0), [head, setHead] = useState(0);
  const [selectedLayer, setSelectedLayer] = useState<LayerSelection>();
  const [selectedZoom, setSelectedZoom] = useState<number>();
  const [selectedSpeed, setSelectedSpeed] = useState<number>();
  const [thumbs, setThumbs] = useState<{ at: number; dataUrl: string }[]>([]), [loadingThumbs, setLoadingThumbs] = useState(false), [retryThumbs, setRetryThumbs] = useState(0);
  const [coverPreview, setCoverPreview] = useState<string>();
  const [error, setError] = useState(''), [message, setMessage] = useState('');
  const [job, setJob] = useState(false), [progress, setProgress] = useState(0), [previewToken, setPreviewToken] = useState<string>();
  const [asset, setAsset] = useState<'master' | 'screen' | 'camera'>('master');
  const [playing, setPlaying] = useState(false), [muted, setMuted] = useState(false), [playhead, setPlayhead] = useState(0);
  const [trim, setTrim] = useState(false), [trimStart, setTrimStart] = useState(0), [trimEnd, setTrimEnd] = useState(0);
  const timelineScroll = useRef<HTMLDivElement>(null);
  const [timelineZoom, setTimelineZoom] = useState(1), [magnetic, setMagnetic] = useState(true);
  const [selectedAudio, setSelectedAudio] = useState<{ kind: 'music' | 'voiceover'; id: string }>();
  const [sourceQuality, setSourceQuality] = useState<RecordingQuality>();
  const [gifStart, setGifStart] = useState(0), [gifDuration, setGifDuration] = useState(5);
  const [audioFormat, setAudioFormat] = useState<'wav' | 'm4a' | 'mp3'>('wav');
  const [converting, setConverting] = useState(false);
  const [customTitle, setCustomTitle] = useState(''), [editingTitle, setEditingTitle] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [speedPickerOpen, setSpeedPickerOpen] = useState(false);
  const [exportDrawer, setExportDrawer] = useState<'quality' | 'dimensions' | 'audio' | 'gifInfo'>();
  const playback = useRef<HTMLVideoElement>(null), compoundPlayer = useRef<CompoundPlayerHandle>(null), track = useRef<HTMLDivElement>(null);
  const musicPreview = useRef<HTMLAudioElement>(null), voiceoverPreview = useRef<HTMLAudioElement>(null);
  const settingsScroll = useRef<HTMLDivElement>(null);
  const settingsMore = useScrollMore(settingsScroll, panelOpen);
  const previewRef = useRef<string | undefined>(undefined), summary = useRef<HTMLParagraphElement>(null);
  const drag = useRef<{ index: number; edge: 'start' | 'end'; x: number; start: number; end: number } | undefined>(undefined);
  const audioDrag = useRef<{ kind: 'music' | 'voiceover'; id: string; x: number; width: number; start: number; length: number; moved: boolean } | undefined>(undefined);
  const auditionIndex = useRef(0);
  const layerDrag = useRef<LayerDrag | undefined>(undefined);
  const zoomDrag = useRef<{ span: RecordingZoomSpan; mode: 'move' | 'start' | 'end'; x: number; width: number } | undefined>(undefined);
  const canvasGesture = useRef<{ snapshot: EditorSnapshot; changed: boolean } | undefined>(undefined);
  const timelineRef = useRef(timeline), trimStartRef = useRef(trimStart), trimEndRef = useRef(trimEnd);
  const history = useRef<{ past: EditorSnapshot[]; future: EditorSnapshot[] }>({ past: [], future: [] });
  const [historyAvailability, setHistoryAvailability] = useState({ undo: false, redo: false });
  timelineRef.current = timeline;trimStartRef.current = trimStart;trimEndRef.current = trimEnd;
  const busy = disabled || job || loadingProject || converting;
  const duration = project?.durationMs ?? clip.durationMs, total = clip.totalBytes ?? clip.bytes;
  const compound = !!project?.sources, independentScreen = !!project?.assets && project.assets.screen.sha256 !== project.assets.master.sha256;
  const timelineDirty = !!project && !!timeline && stableValue(timeline) !== stableValue(defaultRecordingTimeline(project));
  const trimDirty = !!project && (Math.round(trimStart * 1000) !== project.edit.trim.start || Math.round(trimEnd * 1000) !== project.edit.trim.end);
  const dirty = timelineDirty || trimDirty;
  const source = timeline?.source ?? 'master';
  const segments = timeline?.segments ?? [];
  const trackState = timeline?.track ?? { locked: false, hidden: false, muted: false };
  const audioTrackState = timeline?.audioTrack ?? { locked: false, muted: false };
  const videoTrackState = timeline?.videoTrack ?? { locked: false, hidden: false };
  const timelineLocked = busy || trackState.locked;
  const audioLocked = busy || audioTrackState.locked;
  const videoTrackLocked = busy || videoTrackState.locked;
  const textLayers = timeline?.texts ?? [], elementLayers = timeline?.elements ?? [];
  const videoOverlayLayers = timeline?.videoOverlays ?? [];
  // Place overlapping text, elements and video inserts in separate lanes.
  const textLanes = packRecordingLayerLanes(textLayers).filter(lane => lane.length > 0);
  const elementLanes = packRecordingLayerLanes(elementLayers);
  const overlayLaneGroups = [
    { kind: 'text' as const, lanes: textLanes },
    ...(elementLanes.length ? [{ kind: 'element' as const, lanes: elementLanes }] : []),
  ];
  const overlayLaneRows = textLanes.length + elementLanes.length;
  const videoLanes = packRecordingLayerLanes(videoOverlayLayers);
  const selectedOverlayLayers = selectedLayer?.kind === 'text' ? textLayers : selectedLayer?.kind === 'element' ? elementLayers : [];
  const selectedOverlayIndex = selectedLayer ? selectedOverlayLayers.findIndex(layer => layer.id === selectedLayer.id) : -1;
  let trackDuration = 1;
  try { if (timeline) trackDuration = Math.max(1, timelineDuration({ ...timeline, repeat: 1 })); } catch { /* invalid drafts are reported on save */ }
  const zoomRanges = timeline?.composition?.zooms ?? [];
  // The ruler lays out one pass, so the lane maps its ranges through one pass too; the renderer still
  // applies a range on every repeat. An invalid draft simply leaves the lane empty until it is fixed.
  const zoomSpans = useMemo(() => {
    try { return timeline ? recordingZoomSpans({ ...timeline, repeat: 1 }, zoomRanges) : []; } catch { return []; }
  }, [timeline, zoomRanges]);
  // When screen and master share the same footage, screen enables zoom and cursor reconstruction.
  // Separate masters, imported videos and merged projects may require the master source or disable zoom.
  const rawScreenAvailable = !!project && !project.sources && !project.media && !independentScreen;
  const zoomAvailable = !compound && (source === 'screen' || rawScreenAvailable);
  const zoomLaneVisible = zoomAvailable;
  const zoomLaneEditable = zoomLaneVisible && !timelineLocked;
  // Compute suggestions and validate zoom against raw footage. changeZoomTimeline switches the source on write.
  const zoomTimeline = timeline && rawScreenAvailable && timeline.source !== 'screen' ? { ...timeline, source: 'screen' as const } : timeline;
  // Deleting a range from the panel leaves the stored index pointing past the end; treat that as no
  // selection instead of highlighting the wrong card or offering to delete the wrong range.
  const activeZoom = selectedZoom !== undefined && selectedZoom < zoomRanges.length ? selectedZoom : undefined;
  let outputTotal = Number.NaN;
  try { if (timeline) { outputTotal = timelineDuration(timeline);assertRecordingReverseFits(project!.video, timeline); } } catch { /* invalid draft is reported on save */ }
  const audioLanes = timeline ? [
    ...effectiveAudioParts(timeline, 'music').map(part => ({ kind: 'music' as const, label: t('配乐#track'), part, asset: timeline.audio!.music!.asset })),
    ...effectiveAudioParts(timeline, 'voiceover').map(part => ({ kind: 'voiceover' as const, label: t('旁白#track'), part, asset: timeline.audio!.voiceover!.asset })),
  ] : [];
  const canSplitTimeline = !busy && !!timeline && (!trackState.locked || (!audioTrackState.locked && audioLanes.length > 0));
  const audioLaneCount = audioLanes.length;
  const speedLaneVisible = !!project && !!timeline;
  const activeSpeed = selectedSpeed !== undefined && segments[selectedSpeed]?.speed !== undefined ? selectedSpeed : undefined;
  const speedSegment = activeSpeed !== undefined ? segments[activeSpeed] : undefined;
  const currentSpeed = speedSegment?.speed ?? timeline?.speed ?? 1;
  const speedIntervals = segments.map((segment, index) => ({ segment, index })).filter(({ segment }) => segment.speed !== undefined);
  let outputHead = head;
  try { if (timeline) outputHead = recordingOutputTime({ ...timeline, repeat: 1 }, head); } catch { /* invalid draft keeps the source playhead */ }
  // Zoom around the playhead without hijacking normal scrolling during playback.
  const lastTimelineZoom = useRef(timelineZoom);
  useLayoutEffect(() => {
    const viewport = timelineScroll.current;
    if (!viewport || lastTimelineZoom.current === timelineZoom) return;
    lastTimelineZoom.current = timelineZoom;
    const marker = viewport.querySelector<HTMLElement>('.studio-global-playhead');
    if (marker) viewport.scrollLeft = marker.offsetLeft - viewport.clientWidth / 2;
  }, [timelineZoom]);
  // Insert video at the playhead.
  const videoStartAt = Math.round(Number.isFinite(outputHead) ? outputHead : head);

  function effectiveAudioParts(value: RecordingTimeline, kind: 'music' | 'voiceover'): RecordingAudioPart[] {
    const audio = value.audio;
    if (!audio) return [];
    const configured = kind === 'music' ? audio.musicParts : audio.voiceoverParts;
    if (configured?.length) return configured;
    const clip = audio[kind];
    if (!clip) return [];
    return [{
      id: kind, start: clip.start, offset: clip.offset,
      duration: Math.max(100, Math.min(trackDuration - clip.start, clip.asset.durationMs - clip.offset)),
      volume: clip.volume, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut,
    }];
  }
  function splitAtPlayhead() {
    const current = timelineRef.current;
    if (!current) return;
    let output = head;
    try { output = recordingOutputTime(current, head); } catch { /* invalid drafts are reported when saving */ }
    const next = structuredClone(current);
    let changed = false, videoSplit = false, audioSplit = false;
    if (!trackState.locked) {
      try {
        const selectedSegment = next.segments[selected];
        const videoIndex = selectedSegment && head >= selectedSegment.start && head <= selectedSegment.end
          ? selected
          : next.segments.findIndex(segment => head >= segment.start && head <= segment.end);
        next.segments = splitRecordingSegment(next.segments, videoIndex, head);
        changed = videoSplit = true;
      } catch { /* no video cut when the playhead is outside the selected segment */ }
    }
    if (!audioTrackState.locked) {
      for (const kind of ['music', 'voiceover'] as const) {
        const parts = effectiveAudioParts(current, kind), index = parts.findIndex(part => output > part.start && output < part.start + part.duration);
        if (index < 0) continue;
        try {
          const split = splitRecordingAudioPart(parts, index, output, crypto.randomUUID().slice(0, 8));
          next.audio = { ...(next.audio ?? { volume: 1, muted: false, fadeIn: 0, fadeOut: 0 }), [kind === 'music' ? 'musicParts' : 'voiceoverParts']: split };
          changed = audioSplit = true;
        } catch { /* linked source remains unchanged when this part cannot split */ }
      }
    }
    if (!changed) {
      if (trackState.locked && audioTrackState.locked) setError(t('视频轨和音频轨都已锁定，请先解锁要切分的轨道'));
      else if (audioLanes.length > 0) setError(t('播放头不在音频片段的中间位置，视频片段两侧也至少需要保留 100 毫秒'));
      else setError(t('请把播放头移到视频片段内部，并确保切分后左右两侧都至少保留 100 毫秒'));
      return;
    }
    changeTimeline(next);
    const at = clock(head);
    setMessage(videoSplit && audioSplit ? t('已在 {at} 同步切分视频和音频。', { at })
      : videoSplit ? t('已在 {at} 同步切分视频。', { at })
        : t('已在 {at} 同步切分音频。', { at }));
  }

  function snapshot(): EditorSnapshot {
    return { timeline: timelineRef.current ? structuredClone(timelineRef.current) : undefined, trimStart: trimStartRef.current, trimEnd: trimEndRef.current };
  }
  function refreshHistory() {
    setHistoryAvailability({ undo: history.current.past.length > 0, redo: history.current.future.length > 0 });
  }
  function resetHistory() {
    history.current = { past: [], future: [] };refreshHistory();
  }
  function rememberEdit() {
    history.current.past.push(snapshot());
    if (history.current.past.length > MAX_EDITOR_HISTORY) history.current.past.shift();
    history.current.future = [];refreshHistory();
  }
  function changeTimeline(update: RecordingTimeline | ((current: RecordingTimeline) => RecordingTimeline)) {
    const current = timelineRef.current;
    if (!current) return;
    const next = typeof update === 'function' ? update(current) : update;
    if (!next || stableValue(next) === stableValue(current)) return;
    rememberEdit();timelineRef.current = next;setTimeline(next);setMessage('');
    if (stableValue(next.segments) !== stableValue(current.segments) && !next.segments.some(segment => head >= segment.start && head <= segment.end)) {
      const segment = next.segments[Math.max(0, Math.min(selected, next.segments.length - 1))];
      if (segment) sourceHead(segment.start);
    }
  }
  function changeZoomTimeline(next: RecordingTimeline) {
    changeTimeline(rawScreenAvailable ? { ...next, source: 'screen' } : next);
  }
  function useRawScreen() {
    changeTimeline(current => {
      if (current.source === 'screen') return current;
      const { smoothing, ...cursor } = current.cursor;
      return { ...current, source: 'screen', cursor: project?.cursorCapture === 'independent' ? { ...cursor, smoothing: smoothing ?? 120 } : cursor };
    });
  }
  function updateTrack(patch: Partial<NonNullable<RecordingTimeline['track']>>) {
    changeTimeline(current => ({ ...current, track: { ...(current.track ?? { locked: false, hidden: false, muted: false }), ...patch } }));
  }
  function updateAudioTrack(patch: Partial<NonNullable<RecordingTimeline['audioTrack']>>) {
    changeTimeline(current => ({ ...current, audioTrack: { ...(current.audioTrack ?? { locked: false, muted: false }), ...patch } }));
  }
  function updateVideoTrack(patch: Partial<NonNullable<RecordingTimeline['videoTrack']>>) {
    changeTimeline(current => ({ ...current, videoTrack: { ...(current.videoTrack ?? { locked: false, hidden: false }), ...patch } }));
  }
  function updateGeometry(patch: Partial<NonNullable<RecordingTimeline['geometry']>>) {
    changeTimeline(current => ({
      ...current,
      geometry: { rotation: 0, flipHorizontal: false, flipVertical: false, ...current.geometry, ...patch },
    }));
  }
  function snapTime(value: number): number {
    if (!magnetic) return Math.round(value);
    const boundaries = [0, duration, head, ...segments.flatMap(segment => [segment.start, segment.end])];
    return snapTimelineTime(value, boundaries, Math.max(5, 36 / timelineZoom));
  }
  function changeTrimStart(value: number) {
    if (value === trimStartRef.current) return;
    rememberEdit();trimStartRef.current = value;setTrimStart(value);
  }
  function changeTrimEnd(value: number) {
    if (value === trimEndRef.current) return;
    rememberEdit();trimEndRef.current = value;setTrimEnd(value);
  }
  function restoreHistory(target: EditorSnapshot) {
    timelineRef.current = target.timeline;trimStartRef.current = target.trimStart;trimEndRef.current = target.trimEnd;
    setTimeline(target.timeline);setTrimStart(target.trimStart);setTrimEnd(target.trimEnd);setMessage('');
  }
  function undoEditor() {
    const target = history.current.past.pop();
    if (!target) return;
    history.current.future.push(snapshot());restoreHistory(target);refreshHistory();
  }
  function redoEditor() {
    const target = history.current.future.pop();
    if (!target) return;
    history.current.past.push(snapshot());restoreHistory(target);refreshHistory();
  }

  useEffect(() => {
    setProject(undefined);setLoadingProject(true);setTimeline(undefined);setTab('canvas');setPanelOpen(true);setSelected(0);setSelectedLayer(undefined);setSelectedAudio(undefined);setHead(0);setPreviewToken(undefined);
    setAsset('master');setError('');setMessage('');setPlaying(false);setMuted(false);setPlayhead(0);setTrim(false);setTrimStart(0);setTrimEnd(0);
    setSourceQuality(undefined);setGifStart(0);setGifDuration(Math.min(5, clip.durationMs / 1000));setThumbs([]);
    setCustomTitle('');setEditingTitle(false);setInfoOpen(false);setSpeedPickerOpen(false);setSelectedSpeed(undefined);setExportDrawer(undefined);
    timelineRef.current = undefined;trimStartRef.current = 0;trimEndRef.current = 0;resetHistory();
    let canceled = false;
    if (projectLoad.current?.id !== clip.id) {
      projectLoad.current = { id: clip.id, promise: (async () => {
        const existing = unwrap(await window.easyshot.recordingProject(clip.id));
        if (existing || clip.editable) return existing;
        const adopted = unwrap(await window.easyshot.adoptRecordingProject(clip.id));
        await onRefresh();
        return unwrap(await window.easyshot.recordingProject(adopted.id));
      })() };
    }
    projectLoad.current.promise.then(project => {
      if (!project) throw new Error(t('可编辑录屏项目元数据缺失'));
      if (canceled) return;
      try {
        const saved = JSON.parse(localStorage.getItem(draftKey) ?? 'null');
        if (saved && saved.revision === project.revision && Date.now() - saved.at < 7 * 86400000)
          setRecovery(parseRecordingTimeline(saved.timeline, project.durationMs, !!project.assets?.camera, project.events, project.cursorCapture));
        else localStorage.removeItem(draftKey);
      } catch { localStorage.removeItem(draftKey); }
      setProject(project);setTimeline(defaultRecordingTimeline(project));setSelected(0);setSelectedLayer(undefined);setHead(project.edit.timeline?.segments[0]?.start ?? project.edit.trim.start);
      setTrim(project.edit.trim.start !== 0 || project.edit.trim.end !== project.durationMs);setTrimStart(project.edit.trim.start / 1000);setTrimEnd(project.edit.trim.end / 1000);
      timelineRef.current = defaultRecordingTimeline(project);trimStartRef.current = project.edit.trim.start / 1000;trimEndRef.current = project.edit.trim.end / 1000;resetHistory();
    }).catch(failure => { if (!canceled) setError(String(failure)); })
      .finally(() => { if (!canceled) setLoadingProject(false); });
    return () => { canceled = true; };
  }, [clip.id, projectAttempt]);

  useEffect(() => {
    if (!project || !timeline || recovery) return;
    if (!timelineDirty) { localStorage.removeItem(draftKey); return; }
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(draftKey, JSON.stringify({ revision: project.revision, at: Date.now(), timeline }));
      } catch { setError(t('草稿空间不足，请保存项目')); }
    }, 450);
    return () => clearTimeout(timer);
  }, [project, timeline, timelineDirty, recovery, draftKey]);

  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => { onBusy(job || converting); }, [job, converting, onBusy]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (busy) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const lower = event.key.toLowerCase();
      if (lower==='y' && event.ctrlKey && !event.altKey && !event.shiftKey) {
        event.preventDefault();redoEditor();return;
      }
      if (lower === 'z' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        if (event.shiftKey) redoEditor();else undoEditor();
        return;
      }
      if (lower === 'b' && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        if (assistant) { setAssistant(false);setPanelOpen(true); } else setPanelOpen(value => !value);
        return;
      }
      if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        if (lower === 'i') {
          event.preventDefault();
          setInfoOpen(value => !value);
        } else if (lower === 's' && canSplitTimeline) {
          event.preventDefault();
          splitAtPlayhead();
        }
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [assistant, busy, canSplitTimeline, head, selected]);
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (expanded && event.key === 'Escape') {
        event.preventDefault();
        setExpanded(false);
        return;
      }
      if (event.defaultPrevented || event.code !== 'Space' || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (busy || compound || previewToken || !playback.current) return;
      if (event.target instanceof Element && event.target.closest('input,textarea,select,button,summary,[contenteditable=true],[role=button],[role=slider],[role=group]')) return;
      event.preventDefault();
      void togglePlayback();
    };
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  });
  useEffect(() => window.easyshot.onExportProgress(value => setProgress(value.fraction)), []);
  useEffect(() => { if (error) summary.current?.focus(); }, [error]);

  useEffect(() => {
    const token = previewRef.current;
    if (!token) return;
    previewRef.current = undefined;setPreviewToken(undefined);
    window.easyshot.releaseRecordingPreview(token).then(result => { unwrap(result); }).catch(failure => setError(t('清理旧时间线预览失败：{error}', { error: String(failure) })));
  }, [timeline && JSON.stringify(timeline), project?.revision]);
  useEffect(() => () => {
    if (previewRef.current) void window.easyshot.releaseRecordingPreview(previewRef.current).then(result => {
      if (!result.ok) console.error('[EasyShot:preview-release]', result.error);
    }).catch(failure => console.error('[EasyShot:preview-release]', failure));
  }, []);


  useEffect(() => {
    if (!project) return;
    const controller = new AbortController();setLoadingThumbs(true);setThumbs([]);
    recordingThumbnails(project.id, timeline?.source ?? 'master', project.durationMs, controller.signal, project.sources).then(setThumbs).catch(failure => {
      if (!(failure instanceof DOMException && failure.name === 'AbortError')) setError(String(failure));
    }).finally(() => { if (!controller.signal.aborted) setLoadingThumbs(false); });
    return () => controller.abort();
  }, [project?.id, timeline?.source, retryThumbs]);

  useEffect(() => { if (playing) setHead(Math.round(playhead)); }, [playhead, playing]);
  useEffect(() => {
    const video = playback.current;
    if (!video) { setPlaying(false);return; }
    setPlaying(!video.paused);
  }, [asset, source, clip.id]);

  function checked(value: RecordingTimeline | undefined = timeline): RecordingTimeline {
    if (!project || !value) throw new Error(t('录屏项目尚未加载'));
    const parsed = parseRecordingTimeline(value, project.durationMs, !!project.assets?.camera, project.events, project.cursorCapture);
    if (compound) assertRecordingCompoundTimeline(parsed);
    assertRecordingReverseFits(project.video, parsed);
    return parsed;
  }
  function action(change: () => RecordingTimeline) {
    try { changeTimeline(change());setMessage(''); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }
  function sourceHead(value: number) {
    if (!Number.isFinite(value) || value < 0 || value > duration) { setError(t('播放头须位于原片范围内'));return; }
    const rounded = Math.round(value);
    const current = timelineRef.current;
    const segmentIndex = current?.segments.findIndex(segment => rounded >= segment.start && rounded <= segment.end) ?? -1;
    if (segmentIndex >= 0 && segmentIndex !== selected) setSelected(segmentIndex);
    setHead(rounded);seek(rounded);
    resetAuditionIndex(rounded);
  }
  function seek(value: number) {
    setPlayhead(value);
    if (compound) { compoundPlayer.current?.seek(value);return; }
    try {
      if (playback.current) {
        playback.current.currentTime = value / 1000;
        const current = timelineRef.current, segment = current?.segments.find(segment => value >= segment.start && value < segment.end);
        if (current && segment) playback.current.playbackRate = recordingSegmentSpeed(current, segment);
      }
    } catch (failure) { setError(String(failure)); }
    syncPreviewAudio(value, false);
  }
  function outputSeek(value: number) {
    const current = timelineRef.current;
    if (!current || !Number.isFinite(value)) return;
    try { sourceHead(timelineSourceTime({ ...current, repeat: 1 }, Math.max(0, Math.min(trackDuration, value)))); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }
  function seekTimelinePointer(clientX: number, element: HTMLElement) {
    const current = timelineRef.current;
    if (!current) return;
    const box = element.getBoundingClientRect();
    const output = Math.max(0, Math.min(trackDuration, (clientX - box.left) / Math.max(1, box.width) * trackDuration));
    outputSeek(output);
  }
  function jumpClip(direction: -1 | 1) {
    if (!timeline) return;
    let position = 0;
    const starts = (timeline.reverse ? [...segments].reverse() : segments).map(segment => {
      const start = position;
      position += (segment.end - segment.start) / recordingSegmentSpeed(timeline, segment);
      return start;
    });
    outputSeek(direction < 0 ? starts.reverse().find(at => at < outputHead - 1) ?? 0
      : starts.find(at => at > outputHead + 1) ?? trackDuration);
  }
  async function togglePlayback() {
    const video = playback.current;if (!video) return;
    if (video.paused) {
      if (timeline?.reverse) {
        await render();
        return;
      }
      resetAuditionIndex(head);
      const segment = timeline ? recordingPlaybackSegments(timeline)[auditionIndex.current] : undefined;
      video.playbackRate = timeline && segment ? recordingSegmentSpeed(timeline, segment) : 1;
      syncPreviewAudio(head, true);
      void video.play().catch(failure => setError(String(failure)));
    } else {
      video.pause();
      syncPreviewAudio(head, false);
    }
  }
  function resetAuditionIndex(sourceMs: number) {
    const current = timelineRef.current;
    if (!current) return;
    const playback = recordingPlaybackSegments(current);
    const index = playback.findIndex(segment => sourceMs >= segment.start && sourceMs < segment.end);
    auditionIndex.current = index >= 0 ? index : 0;
  }
  function advancePlayback(video: HTMLVideoElement) {
    const current = timelineRef.current;
    if (!current || current.reverse || video.paused) return;
    const playback = recordingPlaybackSegments(current), at = video.currentTime * 1000, segment = playback[auditionIndex.current];
    if (!segment) { video.pause();return; }
    video.playbackRate = recordingSegmentSpeed(current, segment);
    if (at >= segment.end - 20) {
      const next = playback[auditionIndex.current + 1];
      if (next) {
        auditionIndex.current++;
        video.playbackRate = recordingSegmentSpeed(current, next);
        video.currentTime = next.start / 1000;
        setHead(next.start);
      } else {
        video.pause();
        setHead(segment.end);
      }
    } else if (at < segment.start - 30) {
      video.currentTime = segment.start / 1000;
    }
  }
  function audioUrl(sha256: string) { return `easyshot-media://recording/${clip.id}/audio/${sha256}`; }
  const previewDucking = useMemo(() => {
    try { return timeline?.duckMusic ? duckRanges(timeline) : []; }
    catch { return []; } // The user can temporarily enter an invalid speed or duration.
  }, [timeline]);
  function syncPreviewAudio(sourceMs: number, play: boolean) {
    const current = timelineRef.current;
    if (!current) return;
    let outputMs = sourceMs;
    try { outputMs = recordingOutputTime(current, sourceMs); } catch { /* invalid drafts do not start tracks */ }
    const sync = (element: HTMLAudioElement | null, kind: 'music' | 'voiceover') => {
      if (!element) return;
      const part = effectiveAudioParts(current, kind).find(value => outputMs >= value.start && outputMs < value.start + value.duration);
      if (!part) { element.pause();return; }
      const local = outputMs - part.start, length = part.duration;
      const expected = (part.offset + local) / 1000;
      if (Math.abs(element.currentTime - expected) > .15) element.currentTime = expected;
      const fadeIn = part.fadeIn > 0 ? Math.min(1, local / part.fadeIn) : 1;
      const fadeOut = part.fadeOut > 0 ? Math.min(1, (length - local) / part.fadeOut) : 1;
      const range = kind === 'music' && previewDucking.find(r => outputMs >= r.start - 80 && outputMs < r.end + 220);
      const gain = range ? 1 - .75 * Math.min(1, (outputMs - range.start + 80) / 80, (range.end + 220 - outputMs) / 220) : 1;
      element.volume = audioTrackState.muted ? 0 : Math.max(0, Math.min(1, part.volume * fadeIn * fadeOut * gain));
      if (play && element.paused) void element.play().catch(failure => setError(t('音频预览失败：{error}', { error: failure instanceof Error ? failure.message : String(failure) })));
      if (!play && !element.paused) element.pause();
    };
    sync(musicPreview.current, 'music');
    sync(voiceoverPreview.current, 'voiceover');
  }

  function retryProject() {
    projectLoad.current = undefined;
    setProjectAttempt(value => value + 1);
  }
  async function saveTimeline() {
    if (!project) return;
    setJob(true);setError('');setMessage('');
    try {
      const updated = unwrap(await window.easyshot.saveRecordingEdit(project.id, { ...project.edit, timeline: checked() }, project.revision));
      localStorage.removeItem(draftKey);setRecovery(undefined);setProject(updated);setMessage(t('时间线和图层设置已保存；原始素材未改变。'));
    } catch (failure) { setError(String(failure)); }
    finally { setJob(false); }
  }
  async function render(format?: 'mp4' | 'gif', draft?: RecordingTimeline) {
    if (!project) return;
    setJob(true);setProgress(0);setError('');setMessage('');
    try {
      const value = checked(draft);
      if (format) {
        const path = unwrap(await window.easyshot.exportRecordingTimeline(project.id, value, project.revision, format));
        if (path) {
          setMessage(t('时间线 {format} 已导出：{path}', { format: format.toUpperCase(), path }));
          setTab(current => current === 'export' ? previousTab.current : current);
        }
      } else {
        const token = unwrap(await window.easyshot.previewRecordingTimeline(project.id, value, project.revision));
        previewRef.current = token;setPreviewToken(token);setMessage(t('时间线预览已生成，画面与导出使用同一渲染流程。'));
      }
    } catch (failure) { setError(String(failure)); }
    finally { setJob(false); }
  }
  async function exportAudio() {
    if (!project || compound) return;
    setJob(true);setProgress(0);setError('');setMessage('');
    try {
      const path = unwrap(await window.easyshot.exportRecordingTimeline(project.id, checked(), project.revision, audioFormat));
      if (path) setMessage(t('混合音频已导出：{path}', { path }));
    } catch (failure) { setError(String(failure)); }
    finally { setJob(false); }
  }
  async function saveSourceEdit() {
    if (!project) return;
    setJob(true);setError('');setMessage('');
    try {
      const edit = { trim: { start: Math.round(trimStart * 1000), end: Math.round(trimEnd * 1000) }, effects: project.edit.effects, ...(timeline ? { timeline: checked() } : {}) };
      const updated = unwrap(await window.easyshot.saveRecordingEdit(project.id, edit, project.revision));
      setProject(updated);setMessage(t('录屏编辑信息已保存；原始素材未改变。'));
    } catch (failure) { setError(String(failure)); }
    finally { setJob(false); }
  }
  async function convertSource(format: 'mp4' | 'gif') {
    setConverting(true);setProgress(0);setError('');setMessage('');
    try {
      const options = format === 'mp4'
        ? (trim ? { format, start: trimStart, duration: trimEnd - trimStart } as const : { format } as const)
        : { format, start: gifStart, duration: gifDuration } as const;
      const quality = sourceQuality ?? project?.video.quality;
      const path = unwrap(await window.easyshot.exportRecording(clip.id, { ...options, ...(quality === undefined ? {} : { quality }) }));
      if (path) setMessage(t('已导出 {format}：{path}', { format: format.toUpperCase(), path }));
    } catch (failure) { setError(String(failure)); }
    finally { setConverting(false); }
  }
  async function saveWebm() {
    setJob(true);setError('');
    try {
      const path = unwrap(await window.easyshot.saveRecording(clip.id));
      if (path) setMessage(t('已保存{kind}：{path}', { kind: project?.media ? t('原始视频') : 'WebM', path }));
    }
    catch (failure) { setError(String(failure)); }
    finally { setJob(false); }
  }
  async function sendQuick() {
    setJob(true);setError('');setMessage('');
    try { unwrap(await window.easyshot.sendRecordingQuickAccess(clip.id)); setMessage(t('已发送原始合成成片；不含时间线后期编辑。')); }
    catch (failure) { setError(String(failure)); }
    finally { setJob(false); }
  }
  async function cleanupDeletions() {
    setJob(true);setError('');
    try { unwrap(await window.easyshot.cleanupRecordingDeletions());await onRefresh();setMessage(t('此前已确认删除的录屏项目已清理。')); }
    catch (failure) { setError(String(failure)); }
    finally { setJob(false); }
  }
  function updateSegment(index: number, edge: 'start' | 'end', value: number) {
    if (timelineLocked) return;
    changeTimeline(current => ({ ...current, segments: current.segments.map((segment, i) => i === index ? { ...segment, [edge]: value } : segment) }));
  }
  function selectTimelineLayer(kind: LayerSelection['kind'], id: string, start: number, seekToStart = true) {
    setSelected(-1);setSelectedLayer({ kind, id });setSelectedAudio(undefined);
    if (seekToStart && Number.isFinite(start)) sourceHead(start);
  }
  function selectAudioPart(kind: 'music' | 'voiceover', id: string) {
    setSelectedLayer(undefined);setSelected(-1);setSelectedAudio({ kind, id });
  }
  const activeText = selectedLayer?.kind === 'text' ? textLayers.find(layer => layer.id === selectedLayer.id) : undefined;
  const editingText = tab === 'text' && activeText;
  const styleTargets = activeText ? textLayers.filter(item=>isSpeechCaption(item)===isSpeechCaption(activeText)) : [];
  function validateTextStyle(candidate:RecordingTimeline, ids:Set<string>) {
    const next=checked(candidate);
    const context=document.createElement('canvas').getContext('2d');
    if (context && project) {
      const size=recordingPostSize(project.video,next.crop,next.geometry);
      for (const layer of next.texts ?? []) {
        if (ids.has(layer.id)) drawRecordingTextSprite(context,recordingTextSpriteSpec(layer),size);
      }
    }
    setError('');
    return next;
  }
  function applyTextStyle() {
    if (!activeText || !timeline) return;
    try {
      const next=validateTextStyle({...timeline,texts:applyRecordingTextStyle(textLayers,activeText)},new Set(styleTargets.map(item=>item.id)));
      changeTimeline(next);
      setMessage(t('已将共用字幕样式应用到 {count} 段文字',{count:styleTargets.length}));
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }
  function addText() {
    if (!timeline || !Number.isFinite(outputTotal)) return;
    const start = Math.max(0, Math.min(Math.round(outputHead), Math.floor(outputTotal) - MIN_RECORDING_TEXT_MS));
    const layer = { ...defaultRecordingTextLayer(crypto.randomUUID(), outputTotal), size: Math.max(8, Math.min(48, Math.round((project?.video.height ?? 1080) * .05))), start, end: Math.min(start + 3000, Math.floor(outputTotal)) };
    try {
      changeTimeline(checked({...timeline, texts:[...textLayers, layer]}));
      selectTimelineLayer('text', layer.id, start, false);
      showPanel('text');
      requestAnimationFrame(() => settingsScroll.current?.querySelector('textarea')?.select());
    } catch (failure) { setError(String(failure)); }
  }
  function openLayer(kind: 'text' | 'element', id:string, start:number) {
    selectTimelineLayer(kind, id, start, false);
    outputSeek(start);
    if (kind === 'text') showPanel('text');
  }
  useLayoutEffect(() => { settingsScroll.current?.scrollTo(0, 0); }, [tab]);
  function revealCanvasSection(selector: '.studio-crop-disclosure' | '.studio-size-presets') {
    if (selector === '.studio-crop-disclosure') setCropOpen(true);
    showPanel('canvas');
    requestAnimationFrame(() => {
      settingsScroll.current?.querySelector(selector)?.scrollIntoView({ block: 'center' });
    });
  }
  function showPanel(next: StudioTab) {
    setAssistant(false);setSpeedPickerOpen(false);
    if (next === 'export' && tab !== 'export') previousTab.current = tab;
    setTab(next);
    setPanelOpen(true);
  }
  function beginCanvasGesture() {
    canvasGesture.current = { snapshot: snapshot(), changed: false };
  }
  function changeCanvasLayer(kind: LayerSelection['kind'], id: string, patch: Partial<RecordingTextLayer> | Partial<RecordingElementLayer> | Partial<RecordingVideoOverlayLayer>) {
    const current = timelineRef.current;
    if (!current) return;
    const next: RecordingTimeline = kind === 'text'
      ? { ...current, texts: (current.texts ?? []).map(layer => layer.id === id ? { ...layer, ...patch } as RecordingTextLayer : layer) }
      : kind === 'element'
        ? { ...current, elements: (current.elements ?? []).map(layer => layer.id === id ? { ...layer, ...patch } as RecordingElementLayer : layer) }
        : { ...current, videoOverlays: (current.videoOverlays ?? []).map(layer => layer.id === id ? { ...layer, ...patch } as RecordingVideoOverlayLayer : layer) };
    if (stableValue(next) === stableValue(current)) return;
    if (canvasGesture.current) canvasGesture.current.changed = true;
    timelineRef.current = next;setTimeline(next);setMessage('');
  }
  function endCanvasGesture(canceled: boolean) {
    const gesture = canvasGesture.current;
    canvasGesture.current = undefined;
    if (!gesture) return;
    if (canceled) { restoreHistory(gesture.snapshot);return; }
    if (!gesture.changed) return;
    history.current.past.push(gesture.snapshot);
    if (history.current.past.length > MAX_EDITOR_HISTORY) history.current.past.shift();
    history.current.future = [];refreshHistory();
  }
  function beginLayerDrag(event: ReactPointerEvent<HTMLElement>, kind: LayerDrag['kind'], id: string, mode: LayerDrag['mode']) {
    if (kind === 'video' ? videoTrackLocked : timelineLocked) return;
    const lane = event.currentTarget.closest('.studio-track');
    const layers = kind === 'text' ? textLayers : kind === 'element' ? elementLayers : videoOverlayLayers;
    const layer = layers.find(value => value.id === id);
    if (!(lane instanceof HTMLElement) || !layer) return;
    event.preventDefault();event.stopPropagation();
    selectTimelineLayer(kind, id, layer.start);
    const box = lane.getBoundingClientRect();
    layerDrag.current = { kind, id, mode, x: event.clientX, width: Math.max(1, box.width), start: layer.start, end: layer.end };
    let captured = false;
    const move = (pointer: PointerEvent) => {
      const state = layerDrag.current, current = timelineRef.current;
      if (!state || !current) return;
      const delta = (pointer.clientX - state.x) / state.width * trackDuration;
      const base = { start: state.start, end: state.end };
      const requested = state.mode === 'move' ? state.start + delta : state.mode === 'start' ? state.start + delta : state.end + delta;
      const nearest = state.mode === 'move' ? requested : snapTime(requested);
      const next = state.mode === 'move' ? moveRecordingLayer(base, delta, trackDuration) : trimRecordingLayer(base, state.mode, nearest, trackDuration);
      const nextTimeline: RecordingTimeline = state.kind === 'text'
        ? { ...current, texts: (current.texts ?? []).map(value => value.id === state.id ? { ...value, start: next.start, end: next.end } : value) }
        : state.kind === 'element'
          ? { ...current, elements: (current.elements ?? []).map(value => value.id === state.id ? { ...value, start: next.start, end: next.end } : value) }
          : { ...current, videoOverlays: (current.videoOverlays ?? []).map(value => value.id === state.id ? { ...value, start: next.start, end: next.end } : value) };
      if (stableValue(nextTimeline) === stableValue(current)) return;
      if (!captured) { rememberEdit();captured = true; }
      timelineRef.current = nextTimeline;setTimeline(nextTimeline);setMessage('');
    };
    const end = () => {
      layerDrag.current = undefined;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }
  function reorderSelectedLayer(delta: -1 | 1) {
    if (!selectedLayer || selectedOverlayIndex < 0) return;
    changeTimeline(current => {
      if (selectedLayer.kind === 'text') return { ...current, texts: reorderRecordingLayers(current.texts ?? [], selectedOverlayIndex, delta) };
      return { ...current, elements: reorderRecordingLayers(current.elements ?? [], selectedOverlayIndex, delta) };
    });
  }
  function beginTrim(event: ReactPointerEvent<HTMLSpanElement>, index: number, edge: 'start' | 'end') {
    if (!project || timelineLocked || !track.current) return;
    event.preventDefault();event.stopPropagation();
    setSelectedLayer(undefined);
    const box = track.current.getBoundingClientRect(), segment = segments[index];
    drag.current = { index, edge, x: event.clientX, start: segment.start, end: segment.end };
    const move = (pointer: PointerEvent) => {
      const state = drag.current, element = track.current;
      if (!state || !element) return;
      const delta = (pointer.clientX - state.x) / Math.max(1, box.width) * trackDuration * (segment.speed ?? timeline?.speed ?? 1) * (timeline?.reverse ? -1 : 1);
      const value = snapTime(state.edge === 'start' ? state.start + delta : state.end + delta);
      const min = state.edge === 'start' ? 0 : state.start + 100, max = state.edge === 'start' ? state.end - 100 : duration;
      updateSegment(state.index, state.edge, Math.max(min, Math.min(max, value)));
    };
    const up = () => { drag.current = undefined;window.removeEventListener('pointermove', move);window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);window.addEventListener('pointerup', up);
  }
  function editSpeedRange(index: number, start: number, end: number, speed: number | undefined) {
    if (timelineLocked) return;
    action(() => {
      const current = checked(), next = setRecordingSpeedRange(current, index, start, end, speed);
      const range = next.findIndex(segment => segment.start === start && segment.speed === speed);
      setSelectedSpeed(speed === undefined || range < 0 ? undefined : range);
      if (range >= 0) setSelected(range);
      return { ...current, segments: next };
    });
  }
  function setSpeedRate(speed: number) {
    if (timelineLocked) return;
    if (activeSpeed !== undefined && speedSegment) editSpeedRange(activeSpeed, speedSegment.start, speedSegment.end, speed);
    else changeTimeline(current => ({ ...current, speed }));
  }
  function addSpeedRange(at = head) {
    if (!timeline || timelineLocked) return;
    setSpeedPickerOpen(false);
    const index = timeline.segments.findIndex(segment => at >= segment.start && at < segment.end);
    if (index < 0) return;
    const segment = timeline.segments[index];
    if (segment.speed !== undefined) { setSelectedSpeed(index);showPanel('speed');return; }
    let start = Math.round(Math.min(segment.end - 100, Math.max(segment.start, at)));
    if (start - segment.start < 100) start = segment.start;
    let end = Math.min(segment.end, start + 1000);
    if (segment.end - end < 100) end = segment.end;
    editSpeedRange(index, start, end, timeline.speed === 2 ? 1 : 2);
    showPanel('speed');
  }
  function beginSpeedDrag(event: ReactPointerEvent<HTMLElement>, index: number, mode: 'move' | 'start' | 'end') {
    const current = timelineRef.current, lane = event.currentTarget.closest('.studio-track');
    if (!current || timelineLocked || !(lane instanceof HTMLElement)) return;
    event.preventDefault();event.stopPropagation();setSelectedSpeed(index);
    const segment = current.segments[index], bounds = recordingSpeedRangeBounds(current, index), box = lane.getBoundingClientRect();
    const initialX = event.clientX, rate = recordingSegmentSpeed(current, segment);
    let captured = false;
    const move = (pointer: PointerEvent) => {
      const delta = Math.round((pointer.clientX - initialX) / Math.max(1, box.width) * trackDuration * rate * (current.reverse ? -1 : 1));
      let start = segment.start, end = segment.end;
      if (mode === 'move') { start = Math.max(bounds.start, Math.min(bounds.end - (end - start), start + delta));end = start + segment.end - segment.start; }
      else if (mode === 'start') start = Math.max(bounds.start, Math.min(end - 100, start + delta));
      else end = Math.min(bounds.end, Math.max(start + 100, end + delta));
      if (start > bounds.start && start - bounds.start < 100) { if (mode === 'move') end -= start - bounds.start;start = bounds.start; }
      if (end < bounds.end && bounds.end - end < 100) { if (mode === 'move') start += bounds.end - end;end = bounds.end; }
      try {
        const next = { ...current, segments: setRecordingSpeedRange(current, index, start, end, rate) };
        if (stableValue(next) === stableValue(timelineRef.current)) return;
        if (!captured) { rememberEdit();captured = true; }
        timelineRef.current = next;setTimeline(next);setSelectedSpeed(next.segments.findIndex(value => value.start === start && value.speed === rate));setMessage('');
      } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    };
    const end = () => { window.removeEventListener('pointermove', move);window.removeEventListener('pointerup', end);window.removeEventListener('pointercancel', end); };
    window.addEventListener('pointermove', move);window.addEventListener('pointerup', end);window.addEventListener('pointercancel', end);
  }
  function addZoomRange(at = head) {
    if (!project || !timeline || !zoomLaneEditable) return;
    try {
      changeTimeline(current => {
        const base = current.composition ?? defaultRecordingComposition(project.video);
        return { ...current, source: rawScreenAvailable ? 'screen' : current.source, composition: parseRecordingComposition({
          ...base,
          zooms: [...base.zooms, recordingZoomAdd({ zooms: base.zooms, head: Math.round(at), durationMs: project.durationMs })],
        }, project.durationMs, project.events) };
      });
      setSelectedZoom(zoomRanges.length);
      showPanel('zoom');
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }
  // Clicking empty space in the zoom lane adds a zoom range without seeking.
  function addZoomAtPointer(clientX: number, element: HTMLElement) {
    const current = timelineRef.current;
    if (!current) return;
    const box = element.getBoundingClientRect();
    const output = Math.max(0, Math.min(trackDuration, (clientX - box.left) / Math.max(1, box.width) * trackDuration));
    let at = output;
    try { at = timelineSourceTime(current, output); } catch { /* invalid drafts clamp to the output clock */ }
    const segment = current.segments.findIndex(value => at >= value.start && at <= value.end);
    if (segment >= 0) setSelected(segment);
    sourceHead(at);
    addZoomRange(at);
  }
  function removeZoomRange(index: number) {
    if (!zoomLaneEditable) return;
    changeTimeline(current => {
      const base = current.composition;
      if (!base) return current;
      return { ...current, composition: { ...base, zooms: base.zooms.filter((_, i) => i !== index) } };
    });
    setSelectedZoom(undefined);
  }
  function zoomLaneKeys(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!zoomLaneEditable) return;
    if (event.key.toLowerCase() === 'z' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) { event.preventDefault();addZoomRange(); }
    else if ((event.key === 'Delete' || event.key === 'Backspace') && activeZoom !== undefined) { event.preventDefault();removeZoomRange(activeZoom); }
  }
  function beginZoomDrag(event: ReactPointerEvent<HTMLElement>, span: RecordingZoomSpan, mode: 'move' | 'start' | 'end') {
    if (!project || !zoomLaneEditable) return;
    const lane = event.currentTarget.closest('.studio-track');
    if (!(lane instanceof HTMLElement)) return;
    event.preventDefault();event.stopPropagation();
    setSelectedZoom(span.zoom);
    const box = lane.getBoundingClientRect();
    zoomDrag.current = { span, mode, x: event.clientX, width: Math.max(1, box.width) };
    let captured = false;
    const move = (pointer: PointerEvent) => {
      const state = zoomDrag.current, current = timelineRef.current;
      if (!state || !current) return;
      const delta = (pointer.clientX - state.x) / state.width * trackDuration;
      const moved = state.mode === 'move' ? recordingZoomMove(state.span, delta) : recordingZoomResize(state.span, delta, state.mode);
      const range = zoomRanges[state.span.zoom];
      if (!range) return;
      // A span is only the part of the range that survives one retained piece, so a move shifts the
      // whole range by the delta while an edge drags only the edge that actually lives in this piece.
      const patch = state.mode === 'move'
        ? { start: range.start + moved.sourceStart - state.span.sourceStart, end: range.end + moved.sourceEnd - state.span.sourceEnd }
        : state.mode === 'start' ? { start: moved.sourceStart } : { end: moved.sourceEnd };
      const base = current.composition ?? defaultRecordingComposition(project.video);
      const nextTimeline: RecordingTimeline = { ...current, source: rawScreenAvailable ? 'screen' : current.source, composition: { ...base, zooms: base.zooms.map((value, index) => index === state.span.zoom ? { ...value, ...patch } : value) } };
      if (stableValue(nextTimeline) === stableValue(current)) return;
      if (!captured) { rememberEdit();captured = true; }
      timelineRef.current = nextTimeline;setTimeline(nextTimeline);setMessage('');
    };
    const up = () => {
      zoomDrag.current = undefined;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }
  function beginAudioDrag(event: ReactPointerEvent<HTMLButtonElement>, kind: 'music' | 'voiceover', id: string) {
    const current = timelineRef.current;
    if (!current || audioLocked) return;
    const part = effectiveAudioParts(current, kind).find(value => value.id === id);
    if (!part) return;
    const lane = event.currentTarget.closest('.studio-track');
    if (!(lane instanceof HTMLElement)) return;
    event.preventDefault();event.stopPropagation();
    selectAudioPart(kind, id);
    const box = lane.getBoundingClientRect();
    audioDrag.current = { kind, id, x: event.clientX, width: Math.max(1, box.width), start: part.start, length: part.duration, moved: false };
    const move = (pointer: PointerEvent) => {
      const state = audioDrag.current, value = timelineRef.current;
      if (!state || !value) return;
      const delta = (pointer.clientX - state.x) / state.width * trackDuration;
      const maximum = Math.max(0, trackDuration - state.length);
      const start = Math.max(0, Math.min(maximum, snapTime(state.start + delta)));
      const parts = effectiveAudioParts(value, kind);
      if (parts.find(part => part.id === state.id)?.start === start) return;
      state.moved = true;
      changeTimeline(latest => ({
        ...latest,
        audio: {
          ...(latest.audio ?? { volume: 1, muted: false, fadeIn: 0, fadeOut: 0 }),
          [kind === 'music' ? 'musicParts' : 'voiceoverParts']: effectiveAudioParts(latest, kind).map(part => part.id === state.id ? { ...part, start } : part),
        },
      }));
    };
    const end = () => {
      audioDrag.current = undefined;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }
  function thumbnailFor(segment: RecordingSegment) {
    return thumbs.filter(thumb => thumb.at <= segment.start).at(-1) ?? thumbs[0];
  }
  function coverImage() {
    const coverAt = timeline?.track?.coverAt;
    if (coverAt === undefined) return undefined;
    return coverPreview ?? thumbnailFor({ start: coverAt, end: coverAt })?.dataUrl;
  }
  function setCurrentFrameAsCover() {
    const video = playback.current;
    let image: string | undefined;
    try {
      if (video && video.videoWidth && video.videoHeight) {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;canvas.height = video.videoHeight;
        canvas.getContext('2d')?.drawImage(video, 0, 0);
        image = canvas.toDataURL('image/jpeg', .88);
      }
    } catch { /* Cross-origin frame protection falls back to the nearest decoded thumbnail. */ }
    setCoverPreview(image);
    updateTrack({ coverAt: Math.round(head) });
    setMessage(t('封面已设置为 {time} 的当前帧。', { time: clock(head) }));
  }

  const dimensions = useMemo(() => {
    if (!project || !timeline) return '';
    try {
      const size = recordingPostSize(project.video, timeline.crop, timeline.geometry);
      const layout = recordingCompositionLayout(timeline.composition ?? defaultRecordingComposition(project.video), size);
      return `${layout.width} × ${layout.height}`;
    } catch { return ''; }
  }, [project?.id, project?.video, timeline?.composition, timeline?.crop, timeline?.geometry]);

  const sourceSection = () => project ? <section className="studio-source-card" aria-label={t('当前录制素材')}>
    <div className="studio-source-main"><VideoCamera size={17} weight="fill" /><strong>{project.media?.name ?? (compound ? t('合并成片') : source === 'screen' ? t('可编辑屏幕') : t('合成成片'))}</strong><span>{clock(project.durationMs)}</span></div>
    {timeline?.track?.coverAt !== undefined && <figure className="studio-cover-preview" aria-label={t('主轨封面预览')}>
      {coverImage() ? <img src={coverImage()} alt={t('主轨封面')} /> : <span aria-hidden="true">{t('封面')}</span>}
      <figcaption>{t('封面 {time}', { time: clock(timeline.track.coverAt) })}</figcaption>
    </figure>}
    {!compound && independentScreen && <label className="studio-field compact">{t('画面')}<select aria-label={t('时间线画面来源')} value={source} disabled={busy} onChange={event => {
      const next = event.target.value === 'screen' ? 'screen' : 'master';
      changeTimeline(current => {
        const { smoothing, ...cursor } = current.cursor;
        return { ...current, source: next, cursor: project.cursorCapture === 'independent' && next === 'screen' ? { ...cursor, smoothing: smoothing ?? 120 } : cursor };
      });
    }}>
      <option value="master">{t('合成成片（保留烧录效果）')}</option>{independentScreen && <option value="screen">{t('独立素材（可编辑相机与光标）')}</option>}
    </select></label>}
    {compound
      ? <details className="studio-disclosure">
        <summary>{t('成员 {count} 条', { count: project.sources?.length ?? 0 })}</summary>
        <ol className="merge-boundaries" aria-label={t('合并成员时间边界')}>{(() => { let at = 0;return (project.sources ?? []).map((member, index) => { const start = at;at += member.durationMs;return <li key={member.id}>{t('第 {index} 条 · {start}–{end} 秒', { index: index + 1, start: seconds(start), end: seconds(at) })}</li>; }); })()}</ol>
      </details>
      : (independentScreen || project.assets?.camera) ? <>
        <label className="studio-field compact">{t('查看')}<select aria-label={t('查看录屏素材')} value={asset} disabled={busy} onChange={event => setAsset(event.target.value === 'camera' ? 'camera' : event.target.value === 'screen' && independentScreen ? 'screen' : 'master')}>
          <option value="master">{t('合成成片')}</option>{independentScreen && <option value="screen">{t('增强前屏幕素材')}</option>}{project.assets?.camera && <option value="camera">{t('独立摄像头')}</option>}
        </select></label>
      </> : null}
  </section> : null;

  const sourceExportSection = () => !compound ? <section className="studio-control-group" aria-label={t('原片导出')}>
    <RecordingQualityControl label={t('原片导出质量')} value={sourceQuality ?? project?.video.quality} disabled={busy} change={setSourceQuality} error={setError} />
    {!clip.compound && <label className="studio-check"><input type="checkbox" aria-label={t('剪辑 MP4')} checked={trim} disabled={busy} onChange={event => setTrim(event.target.checked)} />{t('剪辑 MP4（不改原片）')}</label>}
    {trim && <div className="studio-inline-fields">
      <label>{t('剪辑起点（秒）')}<input type="number" aria-label={t('剪辑起点（秒）')} min="0" max={duration / 1000} step="0.1" value={trimStart} disabled={busy} onChange={event => changeTrimStart(Number(event.target.value))} /></label>
      <label>{t('剪辑终点（秒）')}<input type="number" aria-label={t('剪辑终点（秒）')} min="0" max={duration / 1000} step="0.1" value={trimEnd} disabled={busy} onChange={event => changeTrimEnd(Number(event.target.value))} /></label>
      <button className="studio-chip" disabled={busy} onClick={() => { const video = playback.current;if (!video) return;try { video.currentTime = trimStart;void video.play(); } catch (failure) { setError(String(failure)); } }}>{t('预览选段')}</button>
    </div>}
    <div className="studio-inline-fields">
      <label>{t('GIF 起点（秒）')}<input type="number" aria-label={t('GIF 起点（秒）')} min="0" step="0.1" value={gifStart} disabled={busy} onChange={event => setGifStart(Number(event.target.value))} /></label>
      <label>{t('GIF 时长（秒）')}<input type="number" aria-label={t('GIF 时长（秒）')} min="0.1" max={Math.min(60, duration / 1000)} step="0.1" value={gifDuration} disabled={busy} onChange={event => setGifDuration(Number(event.target.value))} /></label>
    </div>
    <div className="feature-actions">
      <button className="studio-chip" disabled={busy} onClick={() => void convertSource('mp4')}>{t('导出 MP4')}</button>
      <button className="studio-chip" disabled={busy} onClick={() => void convertSource('gif')}>{t('导出 GIF')}</button>
      {converting && <button className="studio-chip danger" onClick={() => { void window.easyshot.cancelExport().then(result => { if (!result.ok) setError(result.error); }); }}>{t('取消转换')}</button>}
    </div>
    {converting && <p role="status" className="studio-readout">{t('正在本地转换：{percent}%', { percent: Math.floor(progress * 100) })}<progress aria-label={t('转换进度')} value={progress} max={1} /></p>}
    {project && <><button className="studio-chip" disabled={busy || !trimDirty} onClick={() => void saveSourceEdit()}>{t('保存录屏编辑信息')}</button>{trimDirty && <p role="status" className="studio-readout">{t('剪辑信息尚未保存')}</p>}</>}
  </section> : null;

  const audioExportSection = () => <section className="studio-control-group" aria-label={t('混合音频导出')}>
    <h3>{t('混合音频')}</h3>
    <div className="studio-inline-fields" role="group" aria-label={t('音频导出选项')}>
      <label>{t('格式')}<select aria-label={t('音频导出格式')} value={audioFormat} disabled={busy || compound || !project} onChange={event => setAudioFormat(event.target.value as 'wav' | 'm4a' | 'mp3')}>
        <option value="wav">{t('WAV · 无损 PCM')}</option><option value="m4a">M4A · AAC</option><option value="mp3">MP3 · LAME</option>
      </select></label>
      <button className="studio-primary" type="button" aria-label={t('导出混合音频')} disabled={busy || compound || !project} onClick={() => void exportAudio()}>{t('导出混合音频')}</button>
    </div>
    {job && <p role="status" className="studio-readout">{t('音频导出 {percent}%', { percent: Math.floor(progress * 100) })}<progress aria-label={t('音频导出进度')} value={progress} max={1} /></p>}
  </section>;

  const inspectedSegment = segments[selected] ? selected : 0;
  const segmentsSection = () => timeline && project ? <section className="studio-control-group" aria-label={t('原片播放头与保留片段')}>
    <div className="zoom-block-head">
      <span className="zoom-block-label">{t('保留片段')}</span>
      <div className="zoom-panel-top-actions">
        <label className="zoom-value-pill"><input aria-label={t('时间线播放头（秒）')} type="number" min="0" max={duration / 1000} step="0.001" value={head / 1000} onChange={event => sourceHead(Number(event.target.value) * 1000)} /><span>s</span></label>
        <button className="studio-icon-btn" type="button" title={t('在播放头拆分')} aria-label={t('在播放头拆分')} disabled={!canSplitTimeline} onClick={splitAtPlayhead}><Scissors size={14} /></button>
      </div>
    </div>
    <input aria-label={t('时间线播放头')} type="range" min="0" max={duration} step="1" value={Math.min(head, duration)} onChange={event => sourceHead(Number(event.target.value))} className="studio-range" />
    <div className="timeline-thumbnails" aria-label={t('录屏缩略图时间线')}>
      {loadingThumbs && <p role="status">{t('正在生成本机缩略图…')}</p>}
      {thumbs.map(thumb => <button key={thumb.at} title={t('定位原片 {seconds} 秒', { seconds: seconds(thumb.at) })} disabled={busy} onClick={() => sourceHead(thumb.at)} aria-label={t('定位原片 {seconds} 秒', { seconds: seconds(thumb.at) })}><img src={thumb.dataUrl} alt={t('原片 {seconds} 秒画面', { seconds: seconds(thumb.at) })} /></button>)}
    </div>
    {!loadingThumbs && !thumbs.length && project && <button className="studio-chip" disabled={busy} onClick={() => setRetryThumbs(value => value + 1)}>{t('重试时间线缩略图')}</button>}
    <ol className="timeline-segments compact-segment-list">{segments.map((segment, index) => index === inspectedSegment && <li key={index} className="compact-segment-row">
      <select className="studio-range-picker" aria-label={t('选择片段')} value={index} onChange={event => { const i = Number(event.target.value); sourceHead(segments[i].start); setSelected(i); }}>
        {segments.map((item, i) => <option key={i} value={i}>{t('片段 {index}', { index:i+1 })}</option>)}
      </select>
      {(['start', 'end'] as const).map(key => <label key={key} className="zoom-time-field"><span>{t(key === 'start' ? '起点' : '终点')}</span><input type="number" disabled={timelineLocked} min="0" max={duration / 1000} step="0.001" aria-label={t('片段 {index} {edge}（秒）', { index: index + 1, edge: key === 'start' ? t('起点') : t('终点') })} value={segment[key] / 1000} onChange={event => updateSegment(index, key, Math.round(Number(event.target.value) * 1000))} /></label>)}
      <button type="button" className="studio-icon-btn" title={t('前移')} aria-label={t('前移片段 {index}', { index: index + 1 })} disabled={timelineLocked || index === 0} onClick={() => action(() => { setSelected(index - 1);return { ...checked(), segments: moveRecordingSegment(segments, index, index - 1) }; })}><CaretLeft size={13} /></button>
      <button type="button" className="studio-icon-btn" title={t('后移')} aria-label={t('后移片段 {index}', { index: index + 1 })} disabled={timelineLocked || index === segments.length - 1} onClick={() => action(() => { setSelected(index + 1);return { ...checked(), segments: moveRecordingSegment(segments, index, index + 1) }; })}><CaretRight size={13} /></button>
      <button type="button" className="studio-icon-btn danger" title={t('删除片段')} aria-label={t('删除片段 {index}', { index: index + 1 })} disabled={timelineLocked} onClick={() => action(() => {
        const next = removeRecordingSegment(checked().segments, index);setSelected(Math.min(index, next.length - 1));return { ...checked(), segments: next };
      })}><Trash size={13} /></button>
    </li>)}</ol>
    <p role="status" className="studio-readout compact-status">{compound ? t('合并 {count} 条 · ', { count: project.sources?.length ?? 0 }) : ''}{t('保留 {count} 段', { count: segments.length })}{timeline.repeat !== undefined && timeline.repeat !== 1 ? t(' · 循环 {count} 次', { count: timeline.repeat }) : ''}{timeline.reverse ? t(' · 倒放') : ''}{t(' · 输出 {duration} 秒', { duration: Number.isFinite(outputTotal) ? seconds(outputTotal) : t('无效') })}{timelineDirty ? t(' · 时间线尚未保存') : ''}</p>
  </section> : null;

  const speedSection = () => timeline ? <section className="studio-control-group" aria-label={t('输出速率')}>
    <div className="zoom-panel-top">
      <div className="zoom-panel-title">
        <Gauge size={16} weight="bold" />
        {speedIntervals.length ? <select className="studio-range-picker" aria-label={t('选择速度区间')} value={activeSpeed ?? ''} onChange={event => {
          const value = event.target.value;
          setSelectedSpeed(value === '' ? undefined : Number(value));
          if (value !== '') { sourceHead(segments[Number(value)].start); setSelected(Number(value)); }
        }}>
          <option value="">{t('默认速度')}</option>
          {speedIntervals.map(({index}, ordinal) => <option key={index} value={index}>{t('速度区间 {index}', { index:ordinal+1 })}</option>)}
        </select> : <h3>{t('默认速度')}</h3>}
      </div>
      <button type="button" className="studio-icon-btn" title={t('添加速度区间')} aria-label={t('添加速度区间')} disabled={timelineLocked} onClick={() => addSpeedRange()}><Plus size={14} /></button>
      <label className="zoom-value-pill"><input aria-label={t('输出速率（倍）')} type="number" min="0.25" max="4" step="0.05" value={currentSpeed} disabled={timelineLocked} onChange={event => setSpeedRate(Number(event.target.value))} /><span>x</span></label>
    </div>
    {speedSegment && activeSpeed !== undefined && <>
      <div className="zoom-block-head">
        {(['start', 'end'] as const).map(edge => <label key={edge} className="zoom-time-field"><span>{t(edge === 'start' ? '起点' : '终点')}</span><input aria-label={t(edge === 'start' ? '速度区间起点（秒）' : '速度区间终点（秒）')} type="number" min="0" max={duration / 1000} step="0.001" value={speedSegment[edge] / 1000} disabled={timelineLocked} onChange={event => editSpeedRange(activeSpeed, edge === 'start' ? Math.round(Number(event.target.value) * 1000) : speedSegment.start, edge === 'end' ? Math.round(Number(event.target.value) * 1000) : speedSegment.end, currentSpeed)} /></label>)}
        <button type="button" className="studio-icon-btn danger" aria-label={t('移除速度区间')} title={t('移除速度区间')} disabled={timelineLocked} onClick={() => editSpeedRange(activeSpeed, speedSegment.start, speedSegment.end, undefined)}><Trash size={14} /></button>
      </div>
    </>}
    <div className="zoom-slider-line studio-speed-slider">
      <input aria-label={t('输出速率滑块')} type="range" min="0.25" max="4" step="0.05" value={currentSpeed} disabled={timelineLocked} onChange={event => setSpeedRate(Number(event.target.value))} />
    </div>
    <div className="zoom-preset-pills speed-presets">{[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 4].map(speed => <button key={speed} type="button" className="zoom-pill" aria-pressed={currentSpeed === speed} aria-label={t('输出速率 {speed} 倍', { speed })} disabled={timelineLocked} onClick={() => setSpeedRate(speed)}>{speed}x</button>)}</div>
  </section> : null;

  const timePanel = () => <>
    {segmentsSection()}
    {timeline ? <section className="studio-control-group" aria-label={t('循环设置')}>
      <div className="zoom-block-head">
        <span className="zoom-block-label">{t('循环次数')}</span>
        <div className="zoom-panel-top-actions">
          <label className="zoom-value-pill"><input aria-label={t('循环次数')} type="number" min="1" max="6" step="1" value={timeline.repeat ?? 1} disabled={busy} onChange={event => changeTimeline(current => ({ ...current, repeat: Number(event.target.value) }))} /><span>×</span></label>
          <button type="button" className="studio-icon-btn" aria-pressed={timeline.reverse ?? false} title={t('反向播放')} aria-label={t('反向播放整条时间线')} disabled={busy} onClick={() => changeTimeline(current => ({ ...current, reverse: !(current.reverse ?? false) }))}><ArrowsLeftRight size={14} /></button>
        </div>
      </div>
      <div className="zoom-preset-pills loop-presets">{[1, 2, 3, 4, 5, 6].map(repeat => <button key={repeat} type="button" className="zoom-pill" aria-pressed={(timeline.repeat ?? 1) === repeat} aria-label={t('循环 {count} 次', { count: repeat })} disabled={busy} onClick={() => changeTimeline(current => ({ ...current, repeat }))}>{repeat}×</button>)}</div>
    </section> : null}
  </>;

  const audioLevels = () => <div className="studio-drawer-row">
    <span className="studio-popover-title">{t('音频')}</span>
    <button type="button" className="studio-chip" aria-pressed={!audioMuted && audioVolumePct === 100} disabled={busy}
      onClick={() => changeTimeline(current => ({ ...current, track: { ...(current.track ?? { locked: false, hidden: false, muted: false }), muted: false }, audio: { ...(current.audio ?? { volume: 1, muted: false, fadeIn: 0, fadeOut: 0 }), muted: false, volume: 1 } }))}>{t('保留原音')}</button>
    <button type="button" className="studio-chip" aria-pressed={audioMuted} disabled={busy}
      onClick={() => changeTimeline(current => ({ ...current, audio: { ...(current.audio ?? { volume: 1, muted: false, fadeIn: 0, fadeOut: 0 }), muted: !audioMuted } }))}>{t('静音')}</button>
    <label className="studio-drawer-slider">{t('自定义音量')}
      <input type="range" aria-label={t('快捷原声音量')} min="0" max="100" step="5" value={audioMuted ? 0 : audioVolumePct} disabled={busy}
        onChange={event => {
          const vol = Number(event.target.value) / 100;
          changeTimeline(current => ({ ...current, track: { ...(current.track ?? { locked: false, hidden: false, muted: false }), muted: false }, audio: { ...(current.audio ?? { volume: 1, muted: false, fadeIn: 0, fadeOut: 0 }), muted: vol === 0, volume: vol } }));
        }} />
      <span>{audioMuted ? '0%' : `${audioVolumePct}%`}</span>
    </label>
  </div>;

  const exportPanel = () => {
    const quality = timeline?.quality ?? 'standard';
    const qualityLabel = quality === 'low' ? t('低 · 2 Mbps') : quality === 'high' ? t('高 · 12 Mbps') : t('标准 · 6 Mbps');
    return <>
      {project ? <>
        <section className="studio-control-group export-overview" aria-label={t('时间线导出')}>
          <div className="zoom-panel-top">
            <div className="zoom-panel-title">
              <ArrowUpRight size={16} weight="bold" />
              <h3>{t('导出时间线')}</h3>
              <span className="zoom-mode-badge">{compound ? frameLabel(project.sources?.length ?? 0) : t('当前草稿')}</span>
            </div>
          </div>
          {timeline ? <>
            <div className="export-summary-grid">
              <div><span>{t('时长')}</span><strong>{Number.isFinite(outputTotal) ? t('{duration} 秒', { duration: seconds(outputTotal) }) : t('无效')}</strong></div>
              <div><span>{t('画面')}</span><strong>{dimensions || t('原片尺寸')}</strong></div>
              <div><span>{t('画质')}</span><strong>{qualityLabel}</strong></div>
            </div>
            <div className="studio-export-options" role="group" aria-label={t('导出设置')}>
              <button type="button" className="studio-option" aria-pressed={exportDrawer === 'quality'} aria-label={t('快捷画质设置')} onClick={() => setExportDrawer(current => current === 'quality' ? undefined : 'quality')}>{t('画质')} · {qualityShortLabel}</button>
              <button type="button" className="studio-option" aria-pressed={exportDrawer === 'dimensions'} aria-label={t('快捷尺寸设置')} onClick={() => setExportDrawer(current => current === 'dimensions' ? undefined : 'dimensions')}>{t('尺寸')} · {dimensions || `${project.video.width} × ${project.video.height}`}</button>
              <button type="button" className="studio-option" aria-pressed={exportDrawer === 'audio'} aria-label={t('快捷音频设置')} onClick={() => setExportDrawer(current => current === 'audio' ? undefined : 'audio')}>{t('音频')} · {audioMuted ? t('静音') : `${audioVolumePct}%`}</button>
              <button type="button" className="studio-option" aria-pressed={exportDrawer === 'gifInfo'} aria-label={t('快捷 GIF 信息')} onClick={() => setExportDrawer(current => current === 'gifInfo' ? undefined : 'gifInfo')}>GIF · {t('{count} 帧', { count: gifFramesCount })}</button>
            </div>
            <div className="studio-output-info">
              {compound && <span className="editor-footer-note">{t('合并项目 · 无自己的原片文件')}</span>}
              <span className="studio-estimated-size">{t('预计尺寸')} ~{estimatedSizeMb} MB</span>
              <span>{t('原片 {time}', { time: clock(project.durationMs) })}</span>
            </div>
            {exportDrawer && <div className="studio-export-drawer" role="region" aria-label={t('导出快捷抽屉')}>
              {exportDrawer === 'quality' && <div className="studio-drawer-row">
                <span className="studio-popover-title">{t('画质')}</span>
                {([['low', '低 · 2 Mbps'], ['standard', '标准 · 6 Mbps'], ['high', '高 · 12 Mbps']] as const).map(([q, label]) => <button key={q} type="button" className="studio-chip"
                  aria-pressed={activeQuality === q} disabled={busy} onClick={() => changeTimeline(current => ({ ...current, quality: q }))}>{t(label)}</button>)}
              </div>}
              {exportDrawer === 'dimensions' && <div className="studio-drawer-row">
                <span className="studio-popover-title">{t('尺寸')}</span>
                <button type="button" className="studio-chip" aria-pressed={!timeline.composition?.enabled} disabled={busy}
                  onClick={() => changeTimeline(current => ({ ...current, composition: { ...(current.composition ?? defaultRecordingComposition(project.video)), enabled: false } }))}>{t('原始')} ({project.video.width}×{project.video.height})</button>
                {[90, 80, 60, 50, 40, 30, 20].map(percent => {
                  const base = recordingPostSize(project.video, timeline.crop, timeline.geometry);
                  const targetW = Math.max(32, Math.round(base.width * percent / 100 / 2) * 2);
                  const comp = timeline.composition;
                  return <button key={percent} type="button" className="studio-chip" disabled={busy}
                    aria-pressed={!!comp?.enabled && comp.aspect === 'native' && comp.width === targetW}
                    onClick={() => changeTimeline(current => ({ ...current, composition: { ...(current.composition ?? defaultRecordingComposition(project.video)), enabled: true, aspect: 'native', width: targetW, height: undefined } }))}>{percent}%</button>;
                })}
                <button type="button" className="studio-chip" onClick={() => { setExportDrawer(undefined);revealCanvasSection('.studio-size-presets'); }}>{t('更多画幅设置')}</button>
              </div>}
              {exportDrawer === 'audio' && audioLevels()}
              {exportDrawer === 'gifInfo' && <div className="studio-drawer-row">
                <span className="studio-popover-title">{t('GIF 信息')}</span>
                <span className="studio-drawer-meta">{dimensions || `${project.video.width} × ${project.video.height}`} · {gifFps} fps · {t('{count} 帧', { count: gifFramesCount })}</span>
                <button type="button" className="studio-chip primary" disabled={busy} onClick={() => { setExportDrawer(undefined);void render('gif'); }}>{t('导出 GIF')}</button>
              </div>}
              <button type="button" className="studio-icon-button studio-drawer-close" aria-label={t('关闭导出快捷抽屉')} onClick={() => setExportDrawer(undefined)}><X size={13} /></button>
            </div>}
            <RecordingQualityControl label={t('时间线导出质量')} value={timeline.quality} disabled={busy} change={quality => changeTimeline(current => ({ ...current, quality }))} error={setError} />
            <div className="feature-actions export-actions">
              <button className="studio-primary export-main-action" disabled={busy} onClick={() => void render('mp4')}>{t('导出时间线 MP4')}</button>
              <button className="studio-chip" disabled={busy} onClick={() => void render('gif')}>{t('导出时间线 GIF')}</button>
            </div>
            {job && <p role="status" className="studio-readout">{t('时间线转换 {percent}%', { percent: Math.floor(progress * 100) })}<progress aria-label={t('时间线转换进度')} value={progress} max={1} /></p>}
            {timelineDirty && <p className="studio-export-note important">{t('时间线有未保存修改；导出使用当前草稿，重启前请保存。')}</p>}
          </> : <p role="status" className="studio-readout">{t('正在加载时间线…')}</p>}
        </section>
        {audioExportSection()}
        <section className="studio-control-group" aria-label={t('原始文件')}>
          <h3>{t('原始文件')}</h3>
          {compound
            ? null
            : <>
              <div className="feature-actions">
                <button className="studio-chip" disabled={busy} onClick={() => void saveWebm()}>{project.media ? t('保存原始视频') : t('保存 WebM')}</button>
                <button className="studio-chip" disabled={busy} onClick={() => void sendQuick()}>{t('发送原片到快捷浮窗')}</button>
              </div>
            </>}
        </section>
        {!compound && <details className="studio-disclosure export-original">
          <summary>{t('原片直接导出（不套用时间线）')}</summary>
          {sourceExportSection()}
        </details>}
      </> : <section className="studio-control-group">
        <h3>{t('导出')}</h3>
        <div className="feature-actions">
          <button className="studio-chip" disabled={busy} onClick={() => void saveWebm()}>{t('保存 WebM')}</button>
          <button className="studio-chip" disabled={busy} onClick={() => void sendQuick()}>{t('发送原片到快捷浮窗')}</button>
        </div>
        <EmptyPanel loading={loadingProject} retry={retryProject} />
      </section>}
    </>;
  };

  const canvasPanel = () => timeline && project ? <>
    <RecordingCompositionControls timeline={timeline} project={project} disabled={busy} preview={thumbs[0]?.dataUrl} change={changeTimeline} error={setError} />
    <details className="studio-disclosure studio-crop-disclosure" open={cropOpen} onToggle={event => setCropOpen(event.currentTarget.open)}>
      <summary>{t('裁剪与画面位置')}</summary>
      <RecordingPostControls timeline={timeline} project={project} disabled={busy} change={changeTimeline} error={setError} />
      <RecordingPictureControls timeline={timeline} disabled={busy} change={changeTimeline} error={setError} />
    </details>
    {sourceSection()}
  </> : <EmptyPanel project={project} loading={loadingProject} retry={retryProject} />;

  const zoomPanel = () => timeline && project && zoomTimeline ? <RecordingZoomControls timeline={zoomTimeline} project={project} head={head} disabled={busy}
    preview={thumbs[0]?.dataUrl}
    change={changeZoomTimeline} error={setError} selected={activeZoom} onSelect={index => setSelectedZoom(index)}
    onUseRawScreen={independentScreen && !compound ? useRawScreen : undefined} /> : <EmptyPanel project={project} loading={loadingProject} retry={retryProject} />;

  const speedPanel = () => <>
    {!project && <EmptyPanel loading={loadingProject} retry={retryProject} />}
    {speedSection()}
    {timePanel()}
  </>;

  async function importVideoOverlay(): Promise<RecordingVideoOverlayAsset | undefined> {
    if (!project) return undefined;
    setError('');setMessage('');
    try { return unwrap(await window.easyshot.importRecordingVideoOverlay(project.id)) ?? undefined; }
    catch (failure) { setError(String(failure));return undefined; }
  }
  async function insertVideoAtPlayhead() {
    if (!project || !timeline || videoTrackLocked) return;
    const asset = await importVideoOverlay();
    if (!asset) return;
    const start = Math.max(0, Math.min(Math.round(trackDuration - 100), videoStartAt));
    const end = Math.min(Math.round(trackDuration), start + Math.max(100, asset.durationMs));
    const id = crypto.randomUUID().slice(0, 8);
    changeTimeline(current => ({
      ...current,
      videoOverlays: [...(current.videoOverlays ?? []), { id, start, end, x: 0.72, y: 0.72, width: 0.36, height: 0.36, opacity: 100, asset }],
    }));
    selectTimelineLayer('video', id, start, false);
  }

  const defaultTitle = project?.media?.name ?? (compound ? t('合并录屏') : t('录屏项目'));
  const displayTitle = customTitle.trim() || defaultTitle;
  const activeQuality = timeline?.quality ?? 'standard';
  const qualityShortLabel = activeQuality === 'low' ? t('低') : activeQuality === 'high' ? t('高') : t('标准');
  const bitrateMbps = activeQuality === 'low' ? 2 : activeQuality === 'high' ? 12 : 6;
  const effectiveOutSec = Number.isFinite(outputTotal) ? outputTotal / 1000 : duration / 1000;
  const estimatedSizeMb = Math.max(0.1, effectiveOutSec * bitrateMbps / 8).toFixed(1);
  const gifFps = activeQuality === 'low' ? 8 : activeQuality === 'high' ? 15 : 12;
  const gifFramesCount = Math.max(1, Math.round(Math.min(60, effectiveOutSec) * gifFps));
  const audioMuted = trackState.muted || timeline?.audio?.muted === true;
  const audioVolumePct = Math.round((timeline?.audio?.volume ?? 1) * 100);
  const mouseSampleCount = project?.events.filter(event => event.type === 'pointer' || event.type === 'click').length ?? 0;

  let panel: ReactNode;
  switch (tab) {
    case 'text':
      if (activeText && timeline) {
        panel = <StudioTextInspector key={activeText.id} layer={activeText} disabled={busy || !!previewToken}
          begin={beginCanvasGesture} end={endCanvasGesture}
          change={patch=>{
            if(canvasGesture.current) changeCanvasLayer('text',activeText.id,patch);
            else action(()=>validateTextStyle({...timeline,texts:textLayers.map(layer=>layer.id===activeText.id ? {...layer,...patch} : layer)},new Set([activeText.id])));
          }}
          remove={()=>{
            action(()=>checked({...timeline,texts:textLayers.length===1 ? undefined : textLayers.filter(layer=>layer.id!==activeText.id)}));
            setSelectedLayer(undefined);
            showPanel('tools');
          }}/>;
        break;
      }
      // A selection can disappear on undo. Keep the regular tools accessible.
    case 'voice':
    case 'audio':
    case 'tools': panel = project && timeline && <>
      {tab === 'audio' && <button type="button" className="studio-voice-link" onClick={()=>showPanel('voice')}><Microphone size={16}/>{t('文字转语音与离线克隆')}<CaretRight size={13}/></button>}
      {tab === 'audio' && <section className="studio-control-group studio-levels">{audioLevels()}</section>}
      <RecordingTools speechSource={speechSource} audioHint={audioHint} voiceTab={tab==='voice'} audioTab={tab === 'audio'} onAudioTab={on => showPanel(on ? 'audio' : 'tools')} key={clip.id} id={clip.id} timeline={timeline} locked={busy || !!previewToken}
      compound={!!compound} head={outputHead} video={playback} guides={guides} setGuides={setGuides}
      selection={selectedLayer} selected={selected} seek={sourceHead} apply={next => {
        if (timelineRef.current !== timeline) throw Error(t('时间线已更新，请重试'));
        changeTimeline(checked(next));
      }}
      select={id => selectTimelineLayer('element', id, 0, false)} />
    </>;break;
    case 'canvas': panel = canvasPanel();break;
    case 'zoom': panel = zoomPanel();break;
    case 'speed': panel = speedPanel();break;
    default: panel = exportPanel();
  }
  return <div className="studio-shell" data-expanded={expanded && !previewToken && !compound ? true : undefined}>
    <StudioTooltips />
    <header className="studio-header">
      <div className="studio-brand">
        <button className="studio-close" type="button" aria-label={t('关闭编辑器')} disabled={busy} onClick={onClose}><X size={18} /></button>
        <button className="studio-icon-button studio-sidebar-toggle" type="button" aria-label={panelOpen ? t('隐藏属性面板（⌘B）') : t('显示属性面板（⌘B）')} title={panelOpen ? t('隐藏属性面板（⌘B）') : t('显示属性面板（⌘B）')} aria-pressed={panelOpen} onClick={() => { if (assistant) { setAssistant(false);setPanelOpen(true); } else setPanelOpen(value => !value); }}><SidebarSimple size={17} /></button>
        <span className="studio-brand-mark"><BrandMark size={17} /></span>
        {editingTitle ? <input className="studio-title-input" type="text" aria-label={t('文件名')} placeholder={t('文件名')} autoFocus value={customTitle}
          onChange={event => setCustomTitle(event.target.value)}
          onBlur={() => setEditingTitle(false)}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === 'Escape') { event.preventDefault();setEditingTitle(false); } }} />
          : <button type="button" className="studio-project-title studio-project-title-button" title={t('重命名文件')} onClick={() => { setCustomTitle(displayTitle);setEditingTitle(true); }}>{displayTitle}</button>}
        <span className="studio-project-meta">{formatDateTime(clip.createdAt)} · {clock(duration)}</span>
      </div>
      <div className="studio-header-actions">
        <button className="studio-icon-button studio-ai-toggle" aria-label={t('AI 剪辑')} title={t('AI 剪辑')} aria-pressed={assistant} disabled={!project || busy} onClick={()=>{setAssistantMounted(true);setAssistant(!assistant);}}><Sparkle size={18} weight={assistant ? 'fill' : 'regular'} /><span>AI</span></button>
        {recovery && <div className="studio-history-controls">
          <button className="studio-link" disabled={busy || timelineDirty} onClick={() => action(() => {
            const next = checked(recovery); setRecovery(undefined); return next;
          })}>{t('恢复草稿')}</button>
          <button className="studio-icon-button" title={t('丢弃草稿')} aria-label={t('丢弃草稿')} onClick={() => { localStorage.removeItem(draftKey);setRecovery(undefined); }}><X size={14}/></button>
        </div>}
        {dirty && <span className="studio-dirty" role="status">{t('未保存')}</span>}
        <button className="studio-icon-button" type="button" aria-label={t('新建录制')} title={t('新建录制')} disabled={busy} onClick={onNew}><VideoCamera size={17} /></button>
        <button className="studio-icon-button" type="button" aria-label={infoOpen ? t('隐藏视频信息（I）') : t('显示视频信息（I）')} title={infoOpen ? t('隐藏视频信息（I）') : t('显示视频信息（I）')} aria-pressed={infoOpen} onClick={() => setInfoOpen(value => !value)}><Info size={17} /></button>
        <div className="studio-history-controls" role="group" aria-label={t('编辑历史')}>
          <button className="studio-icon-button" type="button" aria-label={t('撤销编辑')} title={t('撤销')+' · '+(navigator.platform.includes('Mac')?'⌘Z':'Ctrl+Z')} disabled={busy || !historyAvailability.undo} onClick={undoEditor}><ArrowUUpLeft size={16}/><span>{t('撤销')}</span></button>
          <button className="studio-icon-button" type="button" aria-label={t('重做编辑')} title={t('重做')+' · '+(navigator.platform.includes('Mac')?'⇧⌘Z':'Ctrl+Y')} disabled={busy || !historyAvailability.redo} onClick={redoEditor}><ArrowUUpRight size={16}/><span>{t('重做')}</span></button>
        </div>
        <div className="studio-timeline-output" role="group" aria-label={t('保存与输出')}>
          <button className="studio-tool compact" title={t('保存')} aria-label={t('保存时间线编辑')} disabled={busy || !project || (!timelineDirty && !!project.edit.timeline)} onClick={() => void saveTimeline()}><FloppyDisk size={15} /><span>{t('保存')}</span></button>
          <button className="studio-tool compact" title={t('预览')} aria-label={t('生成时间线预览')} disabled={busy || !project} onClick={() => void render()}><Eye size={15} /><span>{t('预览')}</span></button>
        </div>
        <button className="studio-export-button" aria-label={t('导出设置')} title={t('质量、预览与文件')} aria-pressed={panelOpen && tab === 'export'} disabled={busy} onClick={() => showPanel('export')}><ArrowUpRight size={16} weight="bold" />{t('导出')}</button>
      </div>
    </header>
    <div className="studio-notices">
      {error && <p className="studio-alert" role="alert" tabIndex={-1} ref={summary}>{error}<button className="studio-alert-close" aria-label={t('关闭错误提示')} onClick={() => setError('')}><X size={14} /></button></p>}
      {interrupted > 0 && <p className="studio-warning" role="status">{t('检测到 {count} 个中断录制分块，保留在应用数据的 recordings 目录中。它们可能不完整，未混入可播放的录制列表。', { count: interrupted })}</p>}
      {pendingDeletions > 0 && <section className="studio-warning" aria-label={t('待清理录屏项目')}><p role="status">{t('{count} 个已确认删除的录屏项目尚未清理完毕，仍占用本地空间。', { count: pendingDeletions })}</p><button className="studio-chip" disabled={busy} onClick={() => void cleanupDeletions()}>{t('重试录屏项目清理')}</button></section>}
      {message && <p className="studio-message" role="status">{message}</p>}
    </div>
    {timeline?.audio?.music && <audio ref={musicPreview} className="studio-preview-audio" src={audioUrl(timeline.audio.music.asset.sha256)} preload="auto" aria-label={t('配乐实时试听')} />}
    {timeline?.audio?.voiceover && <audio ref={voiceoverPreview} className="studio-preview-audio" src={audioUrl(timeline.audio.voiceover.asset.sha256)} preload="auto" aria-label={t('旁白实时试听')} />}
    <div className="studio-body">
    {assistantMounted && project && timeline && <div style={{display: !assistant || previewToken ? 'none' : 'contents'}}><StudioAssistant speechSource={speechSource} audioHint={audioHint} visible={assistant && !previewToken} brief={pendingBrief} consumed={()=>{setPendingBrief(undefined);clearBrief();}} clips={clips} dirty={dirty} merge={async (ids,text)=>{
        const merged=unwrap(await window.easyshot.mergeRecordingProjects(ids));
        await onRefresh();
        onSelectClip(merged,text);
      }} seek={sourceHead} project={project} timeline={timeline} head={outputHead} disabled={busy || !!previewToken}
      check={checked} close={()=>setAssistant(false)} apply={value=>{changeTimeline(value);setAssistantMounted(false);}} preview={value=>void render(undefined,value)} /></div>}
      {panelOpen && !assistant && <aside className="studio-panel" data-view={tab} aria-label={t('编辑设置')}>
        <div className="studio-panel-header">
          <nav className="studio-rail" aria-label={t('编辑工具')}>
            {inspectorTabs.map(([id, label, hint]) => {const Icon=tabIcons[id];return <button key={id} className="studio-rail-item" data-studio-tab={id}
              aria-pressed={tab === id || (tab === 'text' && id === 'tools' && !activeText)} aria-label={t(label)} title={t(hint)} onClick={() => showPanel(id)}>
              <Icon size={17} weight={tab===id?'fill':'regular'} aria-hidden="true"/>
              <span className="studio-rail-label">{t(id === 'canvas' ? '画布' : label)}</span>
            </button>;})}
          </nav>
          <button className="studio-icon-button" type="button" aria-label={t('关闭属性面板')} onClick={() => tab === 'export' ? showPanel(previousTab.current) : setPanelOpen(false)}><X size={15} /></button>
        </div>
        <div className="studio-panel-scroll" ref={settingsScroll} data-more={settingsMore || undefined}>{panel}</div>
        {project && <footer className="studio-panel-footer">
        {editingText && <div className="caption-batch">
          <button className="studio-primary" disabled={busy || !!previewToken || styleTargets.length<2}
            title={t('同步样式和位置，保留每段内容、时间和动画')} onClick={applyTextStyle}>
            {t(isSpeechCaption(editingText)?'应用到所有字幕':'应用到所有手动文字')} · {styleTargets.length}
          </button>
        </div>}
        <button className="studio-link" title={t('还原已保存时间线')} aria-label={t('还原已保存时间线')} disabled={busy || (!timelineDirty && !trimDirty)} onClick={() => { if (window.confirm(t('放弃时间线草稿并还原已保存设置？'))) {
          const saved = defaultRecordingTimeline(project);timelineRef.current = saved;trimStartRef.current = project.edit.trim.start / 1000;trimEndRef.current = project.edit.trim.end / 1000;setTimeline(saved);setSelected(0);setSelectedLayer(undefined);setSelectedAudio(undefined);setHead(project.edit.timeline?.segments[0]?.start ?? project.edit.trim.start);setTrimStart(trimStartRef.current);setTrimEnd(trimEndRef.current);resetHistory();setMessage('');
        } }}><ArrowUUpLeft size={editingText ? 16 : 13} />{!editingText && <span>{t('还原已保存')}</span>}</button></footer>}
      </aside>}
      <main className="studio-stage" aria-label={t('视频预览工作区')}>
        <div className={`studio-canvas${trackState.hidden ? ' track-hidden' : ''}`}>
          {previewToken
            ? <video key={previewToken} className="studio-output-preview" crossOrigin="anonymous" src={`easyshot-media://preview/${previewToken}`} controls autoPlay preload="metadata" aria-label={t('时间线渲染预览')} onError={() => setError(t('时间线预览读取失败，请重新生成'))} />
            : compound && project
              ? <RecordingCompoundPlayer key={project.id} ref={compoundPlayer} project={project} onError={setError} onTime={setPlayhead} />
              : project && timeline
                ? <RecordingLivePreview guides={guides} timeline={timeline} project={project} videoRef={playback} time={playhead}
                  selectedLayer={selectedLayer} disabled={busy} onSelect={(kind, id) => {
                    const layer = kind === 'text' ? timeline.texts?.find(value => value.id === id)
                      : kind === 'element' ? timeline.elements?.find(value => value.id === id)
                        : timeline.videoOverlays?.find(value => value.id === id);
                    selectTimelineLayer(kind, id, layer?.start ?? playhead, false);
                    if (kind === 'text') showPanel('text');
                  }}
                  onSelectSource={() => showPanel('canvas')}
                  onChange={changeCanvasLayer} onGestureStart={beginCanvasGesture} onGestureEnd={endCanvasGesture}
                  videoFrame={<video ref={playback} key={`${clip.id}/${asset}`} crossOrigin="anonymous" src={`easyshot-media://recording/${clip.id}${asset === 'master' ? '' : `/${asset}`}`} muted={muted || trackState.muted} preload="metadata" aria-label={t('录制预览')}
                    onTimeUpdate={() => { const video = playback.current;if (!video) return;advancePlayback(video);const at = video.currentTime * 1000;setPlayhead(at);syncPreviewAudio(at, !video.paused);if (trim && video.currentTime >= trimEnd) video.pause(); }}
                    onPlay={() => { setPlaying(true);resetAuditionIndex(playback.current?.currentTime ? playback.current.currentTime * 1000 : head);syncPreviewAudio(playback.current?.currentTime ? playback.current.currentTime * 1000 : head, true); }} onPause={() => { setPlaying(false);syncPreviewAudio(playback.current?.currentTime ? playback.current.currentTime * 1000 : head, false); }} onEnded={() => { setPlaying(false);syncPreviewAudio(head, false); }}
                    onLoadedMetadata={() => { setPlayhead(0);setPlaying(false); }} />} />
                : <video ref={playback} key={`${clip.id}/${asset}`} crossOrigin="anonymous" src={`easyshot-media://recording/${clip.id}${asset === 'master' ? '' : `/${asset}`}`} muted={muted || trackState.muted} preload="metadata" aria-label={t('录制预览')}
                  onTimeUpdate={() => { const video = playback.current;if (!video) return;advancePlayback(video);const at = video.currentTime * 1000;setPlayhead(at);syncPreviewAudio(at, !video.paused);if (trim && video.currentTime >= trimEnd) video.pause(); }}
                  onPlay={() => { setPlaying(true);resetAuditionIndex(playback.current?.currentTime ? playback.current.currentTime * 1000 : head);syncPreviewAudio(playback.current?.currentTime ? playback.current.currentTime * 1000 : head, true); }} onPause={() => { setPlaying(false);syncPreviewAudio(playback.current?.currentTime ? playback.current.currentTime * 1000 : head, false); }} onEnded={() => { setPlaying(false);syncPreviewAudio(head, false); }}
                  onLoadedMetadata={() => { setPlayhead(0);setPlaying(false); }} />}
          <span className="studio-stage-badge sr-only">{previewToken ? t('时间线预览') : compound ? t('合并原片') : project ? t('实时画布') : t('原片预览')}</span>
          {previewToken && <button className="studio-preview-close" aria-label={t('关闭时间线预览')} onClick={() => {
            const token = previewRef.current;previewRef.current = undefined;setPreviewToken(undefined);
            if (token) void window.easyshot.releaseRecordingPreview(token).then(result => { if (!result.ok) setError(result.error); });
          }}><X size={14} />{t('关闭预览')}</button>}
          {infoOpen && <aside className="studio-info-popover" role="region" aria-label={t('视频详情')}>
            <header className="studio-info-head">
              <strong>{t('视频详情')}</strong>
              <button type="button" className="studio-icon-button" aria-label={t('隐藏视频信息（I）')} onClick={() => setInfoOpen(false)}><X size={13} /></button>
            </header>
            <dl className="studio-info-list">
              <div><dt>{t('名称')}</dt><dd>{displayTitle}</dd></div>
              <div><dt>{t('分辨率')}</dt><dd>{project ? `${project.video.width} × ${project.video.height}` : '--'}</dd></div>
              <div><dt>{t('输出尺寸')}</dt><dd>{dimensions || (project ? `${project.video.width} × ${project.video.height}` : '--')}</dd></div>
              <div><dt>{t('持续时间')}</dt><dd>{clock(duration)} ({seconds(duration)}s)</dd></div>
              <div><dt>{t('帧率与总帧数')}</dt><dd>{t('{count} 帧', { count: Math.round(duration / 1000 * (project?.video.fps ?? 30)) })} · {project?.video.fps ?? 30} fps</dd></div>
              <div><dt>{t('鼠标采样点')}</dt><dd>{mouseSampleCount}</dd></div>
              <div><dt>{t('坐标空间')}</dt><dd>{project?.cursorCapture === 'independent' ? t('独立光标') : t('原始')}</dd></div>
              <div><dt>{t('预计尺寸')}</dt><dd>~ {estimatedSizeMb} MB</dd></div>
            </dl>
          </aside>}
        </div>
        {!compound && !previewToken && <div className="studio-playbar">
          <input className="studio-progress" aria-label={t('录制预览进度')} type="range" min="0" max={duration / 1000} step="0.01" value={Math.min(playhead / 1000, duration / 1000)} onChange={event => sourceHead(Number(event.target.value) * 1000)} />
          <div className="studio-playbar-row">
            <button className="studio-icon-button" type="button" aria-label={muted ? t('取消静音录制预览') : t('静音录制预览')} aria-pressed={muted} onClick={() => setMuted(value => !value)}>{muted ? <SpeakerSlash size={18} /> : <SpeakerHigh size={18} />}</button>
            <div className="studio-transport">
              <button className="studio-icon-button" aria-label={t('上一片段')} title={t('上一片段')} disabled={!timeline || busy} onClick={() => jumpClip(-1)}><SkipBack size={17}/></button>
              <button className="studio-play-button" type="button" disabled={busy} aria-label={playing ? t('暂停录制预览') : t('播放录制预览')} onClick={togglePlayback}>{playing ? <Pause size={18} weight="fill" /> : <Play size={18} weight="fill" />}</button>
              <button className="studio-icon-button" aria-label={t('下一片段')} title={t('下一片段')} disabled={!timeline || busy} onClick={() => jumpClip(1)}><SkipForward size={17}/></button>
            </div>
            <button className="studio-icon-button" aria-label={expanded ? t('还原预览') : t('放大预览')} title={expanded ? t('还原预览') : t('放大预览')}
              onClick={() => setExpanded(value => !value)}>{expanded ? <ArrowsIn size={18}/> : <ArrowsOut size={18}/>}</button>
            <span className="studio-time">{clock(playhead)} <span aria-hidden="true">/</span> {clock(duration)}</span>
            <span className="studio-stage-meta sr-only">{t('{size} MB · 仅保存在本机', { size: (total / 1024 / 1024).toFixed(1) })}</span>
          </div>
        </div>}
      </main>
    </div>
    <footer className="studio-timeline" aria-label={t('时间线')}>
      <div className="studio-timeline-toolbar">
        <div className="studio-timeline-tools" role="group" aria-label={t('片段编辑')}>
          <button className="studio-tool" title={t('缩放区间、自动跟随与中心')} aria-label={t('缩放区间、自动跟随与中心')} onClick={() => showPanel('zoom')}><MagnifyingGlassPlus size={16}/>{t('缩放')}</button>
          <button className="studio-tool" title={t('调整播放速度、循环和倒放')} onClick={() => showPanel('speed')}><Gauge size={16}/>{t('变速')}</button>
          <button className="studio-tool cut-action" aria-label={t('拆分')} title={t('在播放头拆分')} disabled={!canSplitTimeline} onClick={splitAtPlayhead}><Scissors size={16} /><span>{t('拆分')}</span></button>
          <button className="studio-tool insert-action" type="button" aria-label={t('在播放头处插入视频')} title={t('在播放头处插入视频')} disabled={videoTrackLocked || !project || !timeline} onClick={() => void insertVideoAtPlayhead()}><Plus size={16} /><span>{t('插入')}</span></button>
          <button className="studio-tool compact" type="button" aria-label={t('添加文字')} title={t('在播放头添加文字')}
            disabled={!timeline || busy || !!previewToken} onClick={addText}><TextT size={16}/></button>
          {!timeline?.audio?.music && <button className="studio-tool compact" type="button" aria-label={t('添加配乐')} title={t('添加配乐')}
            disabled={!timeline || audioLocked || !!previewToken} onClick={() => {
              showPanel('audio');
              requestAnimationFrame(() => settingsScroll.current?.querySelector<HTMLButtonElement>('.studio-import-music')?.click());
            }}><Waveform size={16}/></button>}
          {!selectedLayer && !selectedAudio && <>
          <button className="studio-tool compact" aria-label={t('裁掉播放头左侧')} title={t('裁掉播放头左侧')} disabled={timelineLocked || !project || selected < 0} onClick={() => action(() => ({ ...checked(), segments: (timeline?.reverse ? trimRecordingSegmentRight : trimRecordingSegmentLeft)(segments, selected, head) }))}><ArrowLineLeft size={15} /></button>
          <button className="studio-tool compact" aria-label={t('裁掉播放头右侧')} title={t('裁掉播放头右侧')} disabled={timelineLocked || !project || selected < 0} onClick={() => action(() => ({ ...checked(), segments: (timeline?.reverse ? trimRecordingSegmentLeft : trimRecordingSegmentRight)(segments, selected, head) }))}><ArrowLineRight size={15} /></button>
          <button className="studio-tool compact" aria-label={t('删除选中片段')} title={t('删除选中片段')} disabled={timelineLocked || !project || selected < 0 || segments.length <= 1} onClick={() => action(() => {
            const next = removeRecordingSegment(checked().segments, selected);setSelected(Math.min(selected, next.length - 1));return { ...checked(), segments: next };
          })}><Trash size={15} /></button>
          {segments.length > 1 && <>
            <button className="studio-tool compact" aria-label={t('前移选中片段')} title={t('前移选中片段')} disabled={timelineLocked || !project || selected <= 0} onClick={() => action(() => { setSelected(selected - 1);return { ...checked(), segments: moveRecordingSegment(segments, selected, selected - 1) }; })}><CaretLeft size={15} /></button>
            <button className="studio-tool compact" aria-label={t('后移选中片段')} title={t('后移选中片段')} disabled={timelineLocked || !project || selected < 0 || selected >= segments.length - 1} onClick={() => action(() => { setSelected(selected + 1);return { ...checked(), segments: moveRecordingSegment(segments, selected, selected + 1) }; })}><CaretRight size={15} /></button>
          </>}
          <span className="studio-tool-separator" aria-hidden="true" />
          <button className="studio-tool compact" aria-label={t('倒放主轨')} title={t('倒放主轨')} aria-pressed={timeline?.reverse === true} disabled={timelineLocked || !timeline} onClick={() => changeTimeline(current => ({ ...current, reverse: !(current.reverse ?? false) }))}><ArrowsLeftRight size={15} /></button>
          <button className="studio-tool compact" aria-label={t('镜像主轨')} title={t('水平镜像主轨')} aria-pressed={timeline?.geometry?.flipHorizontal === true} disabled={timelineLocked || !timeline} onClick={() => updateGeometry({ flipHorizontal: !(timeline?.geometry?.flipHorizontal ?? false) })}><FlipHorizontal size={15} /></button>
          <button className="studio-tool compact" aria-label={t('旋转主轨 {degrees}°', { degrees: ((timeline?.geometry?.rotation ?? 0) + 90) % 360 })} title={t('顺时针旋转主轨 90°')} disabled={timelineLocked || !timeline} onClick={() => updateGeometry({ rotation: ((((timeline?.geometry?.rotation ?? 0) + 90) % 360) as 0 | 90 | 180 | 270) })}><ArrowClockwise size={15} /></button>
          <button className="studio-tool compact" aria-label={t('打开主轨裁剪')} title={t('裁剪主轨')} disabled={timelineLocked || !timeline} onClick={() => revealCanvasSection('.studio-crop-disclosure')}><Crop size={15} /></button>
          </>}
          {selectedLayer && selectedLayer.kind !== 'video' && <>
            <span className="studio-tool-separator" aria-hidden="true" />
            <button className="studio-tool compact" aria-label={t('上移选中图层')} title={t('上移选中图层')} disabled={timelineLocked || selectedOverlayIndex <= 0} onClick={() => reorderSelectedLayer(-1)}><CaretUp size={15} /></button>
            <button className="studio-tool compact" aria-label={t('下移选中图层')} title={t('下移选中图层')} disabled={timelineLocked || selectedOverlayIndex < 0 || selectedOverlayIndex >= selectedOverlayLayers.length - 1} onClick={() => reorderSelectedLayer(1)}><CaretDown size={15} /></button>
            <span className="studio-timeline-selection" role="status">{t('{kind} {index}', { kind: selectedLayer.kind === 'text' ? t('文字') : t('元素'), index: selectedOverlayIndex + 1 })}</span>
          </>}
        </div>
        <div className="studio-timeline-clock"><label className="studio-timeline-head"><input aria-label={t('时间线快速定位（秒）')} type="number" min="0" max={trackDuration / 1000} step="0.001" value={Math.round(outputHead) / 1000} onChange={event => outputSeek(Number(event.target.value) * 1000)} />s</label><span>/</span>{Number.isFinite(outputTotal) ? clock(outputTotal) : '--:--'}<span className="studio-timeline-tag">{compound ? t('合并 {count} 条', { count: project?.sources?.length ?? 0 }) : segments.length === 1 ? t('1 段') : t('{count} 段', { count: segments.length })}{timeline?.speed !== undefined && timeline.speed !== 1 ? ` · ${timeline.speed}x` : ''}{timeline?.repeat !== undefined && timeline.repeat !== 1 ? t(' · 循环 {count}', { count: timeline.repeat }) : ''}{timeline?.reverse ? t(' · 倒放') : ''}</span></div>
        <div className="studio-timeline-actions">
          <label className="studio-tool compact" title={t('吸附到播放头和片段边界')}><input aria-label={t('主轨磁吸')} type="checkbox" checked={magnetic} onChange={event => setMagnetic(event.target.checked)} /><Magnet size={14} /></label>
          <button className="studio-tool compact" aria-label={t('缩小时间线')} title={t('缩小时间线')} disabled={timelineZoom <= 1} onClick={() => setTimelineZoom(value => Math.max(1, value / 1.5))}><MagnifyingGlassMinus size={15} /></button>
          <input className="timeline-zoom-slider" type="range" min="1" max="8" step="any" value={timelineZoom}
            aria-label={t('时间线缩放比例')} aria-valuetext={`${Math.round(timelineZoom * 100)}%`} onChange={event => setTimelineZoom(event.target.valueAsNumber)} />
          <button className="studio-tool compact" aria-label={t('放大时间线')} title={t('放大时间线')} disabled={timelineZoom >= 8} onClick={() => setTimelineZoom(value => Math.min(8, value * 1.5))}><MagnifyingGlassPlus size={15} /></button>
          <button className="studio-tool compact" type="button" aria-label={t('适合时间线')} title={t('适合时间线')} disabled={timelineZoom === 1} onClick={() => setTimelineZoom(1)}><ArrowsOutLineHorizontal size={15} /></button>
        </div>
      </div>
      <div className="studio-timeline-scroll" ref={timelineScroll}>
      <div className="studio-timeline-content" data-testid="timeline-content" style={{ minWidth: `${timelineZoom * 100}%` }}>
      {(() => {
        const ratio = Math.max(0, Math.min(1, (Number.isFinite(outputHead) ? outputHead : head) / trackDuration));
        return <span className="studio-global-playhead" style={{ '--playhead-x': `calc(146px + ${ratio * 100}% - ${ratio * 160}px)` } as CSSProperties} />;
      })()}
      <div className="studio-ruler-shell">
        <span className="studio-lane-label studio-ruler-label" aria-hidden="true"><FilmStrip size={14} />{t('轨道')}</span>
        <div className="studio-ruler" role="slider" tabIndex={0} aria-label={t('时间线标尺')} aria-valuemin={0} aria-valuemax={trackDuration}
          aria-valuenow={Math.round(outputHead)} onPointerDown={event => seekTimelinePointer(event.clientX, event.currentTarget)}
          onKeyDown={event => {
            if (event.key === 'ArrowLeft') { event.preventDefault();outputSeek(outputHead - 100); }
            else if (event.key === 'ArrowRight') { event.preventDefault();outputSeek(outputHead + 100); }
          }}><TimelineTicks duration={trackDuration} /></div>
      </div>
      <div className="studio-track-stack" style={{ gridTemplateRows: `${Array.from({ length: overlayLaneRows }, () => '34px ').join('')}${videoLanes.map(() => '34px ').join('')}${zoomLaneVisible ? '28px ' : ''}${speedLaneVisible ? '28px ' : ''}56px ${Array.from({ length: audioLaneCount }, () => '38px').join(' ')}` }}>
        {overlayLaneGroups.map(({ kind, lanes }) => lanes.map((layers, laneIndex) => {
          const trackLabel = kind === 'text' ? t('文字') : t('元素#layer');
          const laneName = laneIndex === 0 ? trackLabel : t('{kind} {index}', { kind: trackLabel, index: laneIndex + 1 });
          const trackAria = laneIndex === 0 ? (kind === 'text' ? t('文字字幕轨道') : t('元素轨道')) : (kind === 'text' ? t('文字字幕轨道 {index}', { index: laneIndex + 1 }) : t('元素轨道 {index}', { index: laneIndex + 1 }));
          return <div className="studio-track-row" key={`${kind}:${laneIndex}`}>
            <span className="studio-lane-label">{kind === 'text' ? <TextT size={15}/> : <Shapes size={15}/>}{laneName}</span>
            <div className={`studio-track studio-overlay-track ${kind}`} aria-label={trackAria}>
              {layers.map(layer => {
                const index = (kind === 'text' ? textLayers : elementLayers).findIndex(item => item.id === layer.id);
                const active = selectedLayer?.kind === kind && selectedLayer.id === layer.id;
                const span = Math.max(1, layer.end - layer.start);
                const name = 'text' in layer ? layer.text.replace(/\s+/g,' ') : layer.image?.name || t(elementNames[layer.kind]);
                return <div key={layer.id} data-layer-kind={kind} data-layer-id={layer.id} title={`${name} · ${seconds(layer.start)}–${seconds(layer.end)} s`} aria-pressed={active} role="button" tabIndex={0}
                  aria-label={t('{track}图层 {index}', { track: trackLabel, index: index + 1 })} className={`studio-overlay-clip${active ? ' selected' : ''}`}
                  style={{ left: `${layer.start / trackDuration * 100}%`, width: `${span / trackDuration * 100}%` }}
                  onPointerDown={event => beginLayerDrag(event, kind, layer.id, 'move')}
                  onClick={() => openLayer(kind, layer.id, layer.start)}
                  onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault();openLayer(kind, layer.id, layer.start); } }}>
                  {'kind' in layer && <span className="studio-element-symbol" aria-hidden="true">
                    {layer.image ? <img src={layer.image.dataUrl} alt="" draggable={false}/> : layer.value || elementSymbols[layer.kind]}
                  </span>}
                  <span className="studio-overlay-clip-name">{name}</span>
                  <span className="studio-overlay-clip-time">{seconds(layer.start)}–{seconds(layer.end)}</span>
                  <span className="studio-overlay-handle start" role="slider" aria-label={t('{track}图层 {index} 起点手柄', { track: trackLabel, index: index + 1 })} aria-valuemin={0} aria-valuemax={trackDuration} aria-valuenow={layer.start} tabIndex={0} onPointerDown={event => beginLayerDrag(event, kind, layer.id, 'start')} />
                  <span className="studio-overlay-handle end" role="slider" aria-label={t('{track}图层 {index} 终点手柄', { track: trackLabel, index: index + 1 })} aria-valuemin={0} aria-valuemax={trackDuration} aria-valuenow={layer.end} tabIndex={0} onPointerDown={event => beginLayerDrag(event, kind, layer.id, 'end')} />
                </div>;
              })}
            </div>
          </div>;
        }))}
        {videoLanes.map((lane, laneIndex) => <div className="studio-track-row video-inserted" key={laneIndex}>
          {laneIndex === 0 ? <TrackControls disabled={busy || !timeline} controls={[
            { id: 'lock', label: videoTrackState.locked ? t('解锁视频轨') : t('锁定视频轨'), pressed: videoTrackState.locked, onToggle: () => updateVideoTrack({ locked: !videoTrackState.locked }) },
            { id: 'hide', label: videoTrackState.hidden ? t('显示视频轨') : t('隐藏视频轨'), pressed: videoTrackState.hidden, onToggle: () => updateVideoTrack({ hidden: !videoTrackState.hidden }) },
            { id: 'mute', label: t('静音视频轨'), pressed: false, note: t('插入视频不进入导出混音，无需静音') },
          ]} extra={<small>{t('视频 {count}', { count: videoOverlayLayers.length })}</small>} />
            : <span className="studio-lane-label">{t('叠加')}<small>{laneIndex + 1}</small></span>}
          <div className={`studio-track studio-video-overlay-track${videoTrackState.hidden ? ' track-hidden' : ''}`}
            aria-label={laneIndex === 0 ? t('视频剪辑栏') : t('视频剪辑栏 {index}', { index: laneIndex + 1 })}>
            {lane.map(layer => {
              const index = videoOverlayLayers.indexOf(layer);
              const left = Math.max(0, Math.min(trackDuration, layer.start));
              const end = Math.max(left + 1, Math.min(trackDuration, layer.end));
              const active = selectedLayer?.kind === 'video' && selectedLayer.id === layer.id;
              return <div key={layer.id} data-video-overlay-id={layer.id} aria-pressed={active} role="button" tabIndex={0}
                title={t('{name} · 拖动移动，两端手柄裁剪', { name: layer.asset.name })} aria-label={t('视频片段 {index}：{name}', { index: index + 1, name: layer.asset.name })}
                className={`studio-video-overlay-clip${active ? ' selected' : ''}`}
                style={{ left: `${left / trackDuration * 100}%`, width: `${(end - left) / trackDuration * 100}%` }}
                onPointerDown={event => beginLayerDrag(event, 'video', layer.id, 'move')}
                onClick={() => selectTimelineLayer('video', layer.id, layer.start)}
                onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault();selectTimelineLayer('video', layer.id, layer.start); } }}>
                <span className="studio-video-overlay-clip-name">{layer.asset.name}</span>
                <span className="studio-video-overlay-clip-time">{seconds(layer.start)}–{seconds(layer.end)}</span>
                <span className="studio-overlay-handle start" role="slider" aria-label={t('视频图层 {index} 起点手柄', { index: index + 1 })} aria-valuemin={0} aria-valuemax={trackDuration} aria-valuenow={layer.start} tabIndex={0} onPointerDown={event => beginLayerDrag(event, 'video', layer.id, 'start')} />
                <span className="studio-overlay-handle end" role="slider" aria-label={t('视频图层 {index} 终点手柄', { index: index + 1 })} aria-valuemin={0} aria-valuemax={trackDuration} aria-valuenow={layer.end} tabIndex={0} onPointerDown={event => beginLayerDrag(event, 'video', layer.id, 'end')} />
              </div>;
            })}
          </div>
        </div>)}
        {zoomLaneVisible && <div className="studio-track-row zoom">
          <span className="studio-lane-label"><MagnifyingGlassPlus size={14}/>{t('缩放')}<small>{zoomRanges.length || ''}</small></span>
          <div className="studio-track studio-zoom-track" role="group" tabIndex={0} aria-label={t('缩放轨道')} onKeyDown={zoomLaneKeys}
            onPointerDown={event => { if ((event.target as HTMLElement).closest('.studio-overlay-handle,.studio-zoom-clip')) return; event.preventDefault();addZoomAtPointer(event.clientX, event.currentTarget); }}>
            {!zoomSpans.length && <span className="studio-zoom-empty">{t('点击空白处或按 Z 添加缩放区间')}</span>}
            {zoomSpans.map(span => {
              const range = zoomRanges[span.zoom];
              if (!range) return null;
              const active = activeZoom === span.zoom;
              return <div key={`${span.zoom}:${span.outputStart}`} role="button" tabIndex={0} aria-pressed={active} aria-label={t('缩放区间 {index}', { index: span.zoom + 1 })}
                title={t('{start}–{end} · {scale} 倍', { start: seconds(span.sourceStart), end: seconds(span.sourceEnd), scale: range.scale })}
                className={`studio-zoom-clip${active ? ' selected' : ''}${range.enabled === false ? ' off' : ''}`}
                style={{ left: `${span.outputStart / trackDuration * 100}%`, width: `${Math.max(1, span.outputEnd - span.outputStart) / trackDuration * 100}%` }}
                onPointerDown={event => beginZoomDrag(event, span, 'move')}
                onClick={() => { setSelectedZoom(span.zoom);showPanel('zoom'); }}
                onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault();setSelectedZoom(span.zoom);showPanel('zoom'); } }}>
                <span className="studio-zoom-clip-scale">{range.scale}×</span>
                {range.start === span.sourceStart && <span className="studio-overlay-handle start" role="slider" aria-label={t('缩放区间 {index} 起点手柄', { index: span.zoom + 1 })} aria-valuemin={0} aria-valuemax={trackDuration} aria-valuenow={span.outputStart} tabIndex={0} onPointerDown={event => beginZoomDrag(event, span, 'start')} />}
                {range.end === span.sourceEnd && <span className="studio-overlay-handle end" role="slider" aria-label={t('缩放区间 {index} 终点手柄', { index: span.zoom + 1 })} aria-valuemin={0} aria-valuemax={trackDuration} aria-valuenow={span.outputEnd} tabIndex={0} onPointerDown={event => beginZoomDrag(event, span, 'end')} />}
              </div>;
            })}
          </div>
        </div>}
        {speedLaneVisible && <div className="studio-track-row speed">
          <button className="studio-lane-label studio-speed-default" title={t('设置默认速度')} aria-label={t('设置默认速度')}
            disabled={timelineLocked} onClick={()=>{setSelectedSpeed(undefined);setSpeedPickerOpen(false);showPanel('speed');}}>
            <Gauge size={14}/>{t('速度')}<small>{timeline?.speed ?? 1}×</small>
          </button>
          <div className="studio-track studio-speed-track" role="group" tabIndex={0} aria-label={t('速度轨道')}
              onPointerDown={event => { if ((event.target as HTMLElement).closest('.studio-speed-clip') || timelineLocked) return;seekTimelinePointer(event.clientX, event.currentTarget);const current = timelineRef.current;if (current) { const box = event.currentTarget.getBoundingClientRect();addSpeedRange(timelineSourceTime({ ...current, repeat: 1 }, Math.max(0, Math.min(trackDuration - 1, (event.clientX - box.left) / Math.max(1, box.width) * trackDuration)))); } }}
              onKeyDown={event => { if (event.target !== event.currentTarget || timelineLocked) return;if (event.key === 'Enter' || event.key === ' ') { event.preventDefault();addSpeedRange(); } else if ((event.key === 'Delete' || event.key === 'Backspace') && activeSpeed !== undefined && speedSegment) { event.preventDefault();editSpeedRange(activeSpeed, speedSegment.start, speedSegment.end, undefined); } }}>
              {!speedIntervals.length && !timelineLocked && <span className="studio-zoom-empty"><Plus size={13} />{t('点击添加变速区间')}</span>}
              {speedIntervals.map(({ segment, index }, ordinal) => {
                const rate = segment.speed ?? timeline?.speed ?? 1, length = (segment.end - segment.start) / rate;
                const forward = segments.slice(0, index).reduce((sum, value) => sum + (value.end - value.start) / (value.speed ?? timeline?.speed ?? 1), 0);
                const left = timeline?.reverse ? trackDuration - forward - length : forward;
                return <div key={index} role="button" tabIndex={timelineLocked ? -1 : 0} aria-disabled={timelineLocked} className={`studio-speed-clip active${activeSpeed === index ? ' selected' : ''}`}
                  style={{ left: `${left / trackDuration * 100}%`, width: `${length / trackDuration * 100}%` }} aria-label={t('速度片段 {speed} 倍', { speed: rate })}
                  title={`${seconds(segment.start)}–${seconds(segment.end)} · ${rate}x`}
                  onPointerDown={event => beginSpeedDrag(event, index, 'move')}
                  onClick={event => { event.stopPropagation();if (!timelineLocked) { setSelectedSpeed(index);setSelected(index);setSpeedPickerOpen(true); } }}
                  onKeyDown={event => { if (timelineLocked) return;if (event.key === 'Enter' || event.key === ' ') { event.preventDefault();setSelectedSpeed(index);setSelected(index);showPanel('speed'); } else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault();editSpeedRange(index, segment.start, segment.end, undefined); } }}>
                  <span className="studio-speed-clip-rate"><Gauge size={13} />{rate}×</span>
                  {(['start', 'end'] as const).map(edge => <span key={edge} className={`studio-overlay-handle ${timeline?.reverse ? edge === 'start' ? 'end' : 'start' : edge}`} role="slider" tabIndex={timelineLocked ? -1 : 0} aria-label={t('速度区间 {index} {edge}手柄', { index: ordinal + 1, edge: t(edge === 'start' ? '起点' : '终点') })} aria-valuemin={0} aria-valuemax={duration} aria-valuenow={segment[edge]} onPointerDown={event => beginSpeedDrag(event, index, edge)} onKeyDown={event => { event.stopPropagation();if (timelineLocked || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;event.preventDefault();const delta = (event.key === 'ArrowRight' ? 100 : -100) * (timeline?.reverse ? -1 : 1);editSpeedRange(index, edge === 'start' ? segment.start + delta : segment.start, edge === 'end' ? segment.end + delta : segment.end, rate); }} />)}
                </div>;
              })}
          </div>
        </div>}
        <div className="studio-track-row source">
          <TrackControls disabled={busy || !timeline} controls={[
            { id: 'lock', label: trackState.locked ? t('解锁主轨') : t('锁定主轨'), pressed: trackState.locked, onToggle: () => updateTrack({ locked: !trackState.locked }) },
            { id: 'hide', label: trackState.hidden ? t('显示主轨') : t('隐藏主轨'), pressed: trackState.hidden, onToggle: () => updateTrack({ hidden: !trackState.hidden }) },
            { id: 'mute', label: trackState.muted ? t('恢复主轨声音') : t('静音主轨'), pressed: trackState.muted, onToggle: () => updateTrack({ muted: !trackState.muted }) },
          ]} extra={<>
            <button type="button" className="studio-cover-action" title={trackState.coverAt === undefined ? t('设置当前帧为封面') : t('封面 {time}', { time: clock(trackState.coverAt) })} aria-label={t('设置当前帧为封面')} aria-pressed={trackState.coverAt !== undefined} disabled={busy || !timeline} onClick={setCurrentFrameAsCover}><ImageSquare size={16} /></button>
          </>} />
          <div className="studio-filmstrip">
            <div className={`studio-track${trackState.hidden ? ' track-hidden' : ''}`} ref={track} aria-label={t('片段轨道')}
              onPointerDown={event => { if (!(event.target as HTMLElement).closest('.studio-clip-handle')) seekTimelinePointer(event.clientX, event.currentTarget); }}>
              {!project && <div className="studio-track-empty">{loadingProject ? t('正在打开项目…') : t('无法打开录屏项目')}</div>}
              {project && segments.map((segment, index) => {
                const length = Math.max(1, segment.end - segment.start) / (segment.speed ?? timeline?.speed ?? 1), forwardLeft = segments.slice(0, index).reduce((sum, value) => sum + (value.end - value.start) / (value.speed ?? timeline?.speed ?? 1), 0);
                const left = timeline?.reverse ? trackDuration - forwardLeft - length : forwardLeft;
                const thumb = thumbnailFor(segment);
                const filmstrip = thumbs.filter(value => value.at >= segment.start && value.at < segment.end);
                return <div key={index} className={`studio-clip${selected === index ? ' selected' : ''}`} style={{ left: `${left / trackDuration * 100}%`, width: `${length / trackDuration * 100}%` }} onClick={() => setSelected(index)}>
                  {(filmstrip.length ? filmstrip : thumb ? [thumb] : []).map((frame, frameIndex, frames) => <img key={frame.at} src={frame.dataUrl} alt="" draggable={false}
                    style={{ left: `${frameIndex / frames.length * 100}%`, right: 'auto', width: `${100 / frames.length}%` }} />)}
                  <span className="studio-clip-index">{project.media?.name ? `${project.media.name} · ` : ''}{index + 1}</span>
                  <span className="studio-clip-time">{seconds(segment.start)}–{seconds(segment.end)}</span>
                  <span className={`studio-clip-handle ${timeline?.reverse ? 'end' : 'start'}`} role="slider" aria-label={t('片段 {index} 起点手柄', { index: index + 1 })} aria-valuenow={segment.start} tabIndex={0} onPointerDown={event => beginTrim(event, index, 'start')} />
                  <span className={`studio-clip-handle ${timeline?.reverse ? 'start' : 'end'}`} role="slider" aria-label={t('片段 {index} 终点手柄', { index: index + 1 })} aria-valuenow={segment.end} tabIndex={0} onPointerDown={event => beginTrim(event, index, 'end')} />
                </div>;
              })}
            </div>

          </div>
        </div>
        {audioLanes.map(lane => {
          const { part, asset } = lane, left = Math.min(Math.max(0, part.start), Math.max(0, trackDuration - 24));
          const end = Math.min(trackDuration, part.start + part.duration);
          const width = Math.max(24, Math.min(end, trackDuration) - left);
          const selected = selectedAudio?.kind === lane.kind && selectedAudio.id === part.id;
          return <div className="studio-track-row audio" key={`${lane.kind}:${part.id}`}>
            <TrackControls className="audio-track-controls" disabled={busy || !timeline} controls={[
              { id: 'lock', label: audioTrackState.locked ? t('解锁{track}轨', { track: lane.label }) : t('锁定{track}轨', { track: lane.label }), pressed: audioTrackState.locked, onToggle: () => updateAudioTrack({ locked: !audioTrackState.locked }) },
              { id: 'mute', label: audioTrackState.muted ? t('恢复{track}轨声音', { track: lane.label }) : t('静音{track}轨', { track: lane.label }), pressed: audioTrackState.muted, onToggle: () => updateAudioTrack({ muted: !audioTrackState.muted }) },
            ]} extra={<small>{((end - part.start) / 1000).toFixed(1)}s</small>} />
            <div className={`studio-track studio-audio-track ${lane.kind}${audioTrackState.muted ? ' track-muted' : ''}`} aria-label={t('{track}轨道', { track: lane.label })}>
              <button type="button" className={`studio-audio-clip${selected ? ' selected' : ''}`} title={t('{name} · 输出第 {start} 秒', { name: asset.name, start: (part.start / 1000).toFixed(1) })}
                style={{ left: `${left / trackDuration * 100}%`, width: `${width / trackDuration * 100}%` }}
                onClick={() => showPanel('audio')} onPointerDown={event => beginAudioDrag(event, lane.kind, part.id)}>
                <RecordingWaveform url={audioUrl(asset.sha256)} label={t('{track}波形', { track: lane.label })} />
                <span className="studio-audio-clip-name">{asset.name}</span>
                <span className="studio-audio-clip-time">{seconds(part.start)}–{seconds(end)}</span>
              </button>
            </div>
          </div>;
        })}
      </div>
      </div>
      </div>
      {speedPickerOpen && timeline && <div className="studio-speed-popover" role="group" aria-label={t('速度倍率选择')}>
        <span className="studio-popover-title">{t(speedSegment ? '区间速度' : '默认速度')}</span>
        <div className="studio-speed-picker-pills">
          {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 4].map(rate => <button key={rate} type="button" className="studio-chip"
            aria-pressed={currentSpeed === rate} aria-label={t('时间线速率 {rate} 倍', { rate })} disabled={timelineLocked}
            onClick={() => { setSpeedRate(rate);setSpeedPickerOpen(false); }}>{rate}×</button>)}
        </div>
        {speedSegment && activeSpeed !== undefined && <button type="button" className="studio-chip danger" aria-label={t('恢复区间默认速度')} disabled={timelineLocked}
          onClick={() => { editSpeedRange(activeSpeed, speedSegment.start, speedSegment.end, undefined);setSpeedPickerOpen(false); }}>{t('恢复区间默认速度')}</button>}
        <button type="button" className="studio-chip" onClick={() => { setSpeedPickerOpen(false);showPanel('speed'); }}>{t('更多速度设置')}</button>
        <button type="button" className="studio-icon-button" aria-label={t('关闭速度倍率选择')} onClick={() => setSpeedPickerOpen(false)}><X size={13} /></button>
      </div>}
    </footer>
  </div>;
}

function EmptyPanel({ project, loading, retry }: { project?: RecordingProject; loading: boolean; retry: () => void }) {
  return <div className="studio-empty-panel"><ImageSquare size={28} /><strong>{loading ? t('正在打开项目…') : project ? t('这里还没有可用设置') : t('无法打开录屏项目')}</strong>{project && <p>{t('先在“素材”中选择画面来源。')}</p>}{!loading && !project && <button type="button" className="studio-chip" onClick={retry}><ArrowClockwise size={16} />{t('重试')}</button>}</div>;
}
