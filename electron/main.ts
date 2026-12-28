import {identityTrack} from './studio-identity.js';
import { app, BrowserWindow, clipboard, ClipboardItem, desktopCapturer, dialog, ipcMain, nativeImage, net, protocol, screen, shell, systemPreferences } from 'electron';
import type { IpcMainInvokeEvent, NativeImage } from 'electron';
import { access, copyFile, mkdir, mkdtemp, open, readFile, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { constants, createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CaptureStore } from './storage.js';
import { sourceIconDataUrl } from './source-icon.js';
import { RecordingStore } from './recordings.js';
import { RecordingProjectStore } from './recording-projects.js';
import { OcrService } from './ocr.js';
import { WebCapture } from './web-capture.js';
import { MediaConverter, validateExport } from './conversion.js';
import { RecordingRenderer } from './recording-render.js';
import type { RecordingCompoundMember } from './recording-render.js';
import { renderRecordingDecoration, renderRecordingElementLayers, renderRecordingShortcuts, renderRecordingTextLayers } from './recording-background.js';
import { recordingCompositionLayout } from '../src/shared/recording-composition.js';
import { MAX_MUSIC_BYTES, recordingPostSize } from '../src/shared/recording-post.js';
import { recognizeSpeech } from './recording-speech.js';
import { voiceInput,renderVoice } from './studio-voice.js';
import { synthesize } from './studio-services.js';
import { modelStatus,installModel,stopModel,startOllama,stopOwnedOllama } from './studio-models.js';
import {musicGrid} from './studio-beats.js';
import { studioCompare, studioRewrite, studioReview, studioDirection, studioVision, studioModels, studioPlan } from './studio-assistant.js';
import { withSpeechTrack } from './studio-track.js';
import { analyzeRecording } from './recording-analysis.js';
import { runMediaProcess } from './media-process.js';
import { parseRecordingTimeline } from '../src/shared/recording-timeline.js';
import { parseRecordingProjectSetup, recordingId } from '../src/shared/recording-project.js';
import { DesktopTools } from './desktop-tools.js';
import { perfMark } from './perf.js';
import { QuickAccessStore } from './quick-access.js';
import { Inbox } from './inbox.js';
import { windowsScreenshotFolder } from './windows-screenshot-folder.js';
import { DesktopMask } from './desktop-mask.js';
import { DesktopShell } from './desktop-shell.js';
import { openAccessibilityPermissionSettings, openInputPermissionSettings, openMediaPermissionSettings, openScreenPermissionSettings } from './screen-permission.js';
import { assertWindowsRecordingPermissions, inspectPermissions } from './permissions.js';
import { InputCapture } from './input.js';
import { ScrollInput } from './scroll-input.js';
import { ScrollFrames } from './scroll-frames.js';
import { WindowFrames } from './window-frames.js';
import { createLocalApiServer } from './local-api.js';
import { ArtifactStore } from './ai-artifacts.js';
import { JobManager } from './ai-jobs.js';
import { createMediaTools } from './ai-media-tools.js';
import { createEditorTools } from './ai-editor-tools.js';
import { AiProjectStore } from './ai-projects.js';
import { AiRendererService } from './ai-renderer.js';
import { createRecordingTools } from './ai-recording-tools.js';
import { createAppTools } from './ai-app-tools.js';
import { decodeQr, validateQrSize } from '../src/shared/qr.js';
import { parseTextStyle } from '../src/shared/text-style.js';
import { createWindowsWindowFrameWorker } from './windows-window-frames.js';
import { ffmpegResourcePath, mapNativeDesktopRect, nativeHelperPath, resolveNativeDisplay, supportsNativeDesktop } from './native-platform.js';
import { copyRecordingFile } from './recording-clipboard.js';
import { scrollSelection } from '../src/shared/scroll.js';
import { readProject, writeProject } from './projects.js';
import { readExportImage, imageExportPath } from './image-exports.js';
import { writeAtomic } from './atomic-file.js';
const exec = promisify(execFile);
// Native helpers and FFmpeg ship beside the app in development and in resources once packaged.
function resourceRoot(): string {
  return app.getAppPath().endsWith('.asar') ? dirname(app.getAppPath())
    : app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'vendor');
}
function helperPath(role: 'input' | 'desktop' | 'recording-screen' | 'scroll-frames' | 'ocr'): string {
  return nativeHelperPath(resourceRoot(), app.isPackaged, role);
}
async function nativeDisplayId(displayId: string): Promise<string> {
  if (process.platform !== 'win32') return displayId;
  const display = screen.getAllDisplays().find(display => String(display.id) === displayId);
  if (!display) throw new Error('录制显示器已断开');
  return resolveNativeDisplay(helperPath('input'), mapNativeDesktopRect(display.bounds, rect => screen.dipToScreenRect(null, rect)));
}
import { parseImageExport } from '../src/shared/image-export.js';
import { FramePresetStore } from './frame-presets.js';
import { ColorPaletteStore } from './color-palette.js';
import { TextPresetStore } from './text-presets.js';
import { RecognitionPreferenceStore } from './recognition-preferences.js';
import { ShortcutPreferenceStore } from './shortcut-preferences.js';
import { defaultShortcutPreferences } from '../src/shared/shortcuts.ts';
import { RecordingPreferenceStore } from './recording-preferences.js';
import { AppearancePreferenceStore } from './appearance-preferences.js';
import { AppPreferenceStore } from './app-preferences.js';
import { installDiagnosticLog, logDiagnostic } from './diagnostic-log.js';
import { tagSrgb } from './png-profile.js';
import { fileNameFor } from '../src/shared/app-preferences.ts';
import { defaultSettingsBundle, parseSettingsBundle } from '../src/shared/settings-bundle.ts';
import { UpdatePreferenceStore } from './update-preferences.js';
import { UpdateService } from './updater.js';
import type { SettingsBundle } from '../src/shared/settings-bundle.ts';
import { appearanceState, applyAppearance, checkAppearanceSender, initializeAppearance, registerAppearanceWindow, windowBackground } from './appearance.js';
import { LocalePreferenceStore } from './locale-preferences.js';
import { applyLocale, checkLocaleSender, initializeLocale, localeState, onLocaleChange, registerLocaleWindow } from './locale.js';
import { t } from '../src/shared/messages/index.ts';
import { parseOcrLanguages } from '../src/shared/recognition.js';
import { maxBackgroundBytes, maxBackgroundPixels, parseBackgroundImage, parseFrameStyle, webpSize } from '../src/shared/frame.js';
import { parseProject } from '../src/shared/project.js';
import { audioCapabilities, MAX_IMPORTED_VIDEO_MS } from '../src/shared/media.js';
import { captureRegionPixels, localWindowTargets, nativeDisplaySize, parseCaptureOptions, repeatSelection, regionPixels, screenCaptureSizes } from '../src/shared/desktop.js';
import { compositeDesktopId, composeDesktopBitmaps, desktopCompositeLayout } from '../src/shared/desktop-composite.js';
import { checkRecordingDisplay, parseRecordingRegion, parseRecordingVideo } from '../src/shared/recording-video.js';
import { parseRecordingProgress, recordingControlBounds } from '../src/shared/recording-desktop.js';
import { captureScreenPreview, RecordingScreen } from './recording-screen.js';
import type { RememberedRegion } from '../src/shared/desktop.js';
import type { AppPreferences, Capture, CaptureOptions, DiagnosticInfo, HistoryMaintenance, RecordingClip, RecordingControlAction, RecordingOptions, RecordingRegion, RecordingTarget, RecordWindow, Rect, Result, ScrollProgress, ScrollTargetStart } from '../src/shared/model.js';

const here = dirname(fileURLToPath(import.meta.url));
let window: BrowserWindow;
let store: CaptureStore;
let recordings: RecordingStore;
let recordingProjects: RecordingProjectStore;
let recordingWriter: { id: string; editable: boolean } | undefined;
let beginningRecording = false;
const ocr = new OcrService();
type RecognitionKind = 'ocr' | 'qr';
const recognitionJobs = new Map<string, { kind: RecognitionKind; dataUrl: string }>();
const recognitionAnchors = new Map<BrowserWindow, BrowserWindow>();
const recognitionWindows = new Set<BrowserWindow>();
const webCapture = new WebCapture();
let recordingGrant: (RecordingOptions & { expires: number }) | undefined;
let recordingActive = false;
let microphoneAllowed = false;
let cameraAllowed = false;
let activeSourceId: string | undefined;
let activeRecordingRegion: RecordingRegion | undefined;
let selectRecordBarTarget: (mode: 'screen' | 'window' | 'region') => Promise<RecordingTarget | null>;
let recordBarWindows: () => Promise<RecordWindow[]>;
let selectRecordBarWindow: (id: string) => Promise<RecordingTarget>;
let recordingDesktop = false;
let inputCapture: InputCapture;
let scrollInput: ScrollInput;
let scrollFrames: ScrollFrames;
let windowFrames: WindowFrames;
interface AutoScrollSession {
  id: string; width: number; height: number; steps: number; deadline: number;
  restorePins: () => void; visible: boolean; stopped: boolean; stepping: boolean;
  manual?: boolean; bounds?: Rect;
  // The region the renderer crops out of every whole-window frame, in window pixels. Windows uses it
  // to crop the live viewport preview to the same content the stitcher is following.
  selection?: Rect;
  // Frames served so far (for the timing diagnostic) and when the window position was last verified.
  frames?: number; checkedAt?: number; traceLines?: number; dumps?: number;
  // Set when frames come from a warm ScreenCaptureKit stream scoped to this sub-rectangle of the
  // window, in the window's own pixels. Frames then arrive already cropped to it, so the renderer
  // matches the pixels directly instead of re-cropping a fresh screenshot every time.
  streamRegion?: Rect;
  // The display the running stream captures. A new region on another display cannot be reached by
  // recropping, so only a matching id may reuse the stream.
  streamDisplay?: string;
}
// Every frame on macOS goes through ScreenCaptureKit, which costs several times what the Windows
// BitBlt path does, so the same page needs a longer wall clock before the step limit is reached. The
// step count and the overlap between frames stay identical: this widens time, not image quality.
const autoScrollBudget = process.platform === 'darwin' ? 180_000 : 120_000;
let autoScroll: AutoScrollSession | undefined;
let scrollPreview: { id: string; bounds: Rect } | undefined;
let stoppingScroll: Promise<void> | undefined;
let capturing = false;
let lastRegion: RememberedRegion | undefined;
let converter: MediaConverter;
let mediaProbe: string;
let analysisEngine: string;
async function transcribeProject(id:string,signal?:AbortSignal) {
  const project = await recordingProjects.load(stringId(id));
  if (project.sources) throw Error('合并项目请分别分析原片');
  return recognizeSpeech(analysisEngine,await recordingProjects.assetPath(project.id,'master'),project.durationMs,signal);
}
async function analyzeProject(id: string, db: number, minimum: number, signal?: AbortSignal) {
  const project = await recordingProjects.load(stringId(id));
  if (project.sources) throw Error('合并项目请分别分析原片');
  return analyzeRecording(analysisEngine, await recordingProjects.assetPath(project.id, 'master'), project.durationMs, db, minimum, signal);
}
let musicProbeTermination: (() => void) | undefined;
let timelineRenderer: RecordingRenderer;
let localApiServer: { listen: () => Promise<number>; close: () => Promise<void> } | undefined;
let timelineJob: Promise<unknown> | undefined;
let timelineCancelled = false;
let timelinePreview: { id: string; projectId: string; path: string; directory: string } | undefined;
let previewRelease = Promise.resolve();
let exporting = false;
let desktopTools: DesktopTools;
let quickAccess: QuickAccessStore;
let inbox: Inbox;
let inboxSignal = false;
let lastCaptureDisplayId: number | undefined;
let framePresets: FramePresetStore;
let textPresets: TextPresetStore;
let colorPalette: ColorPaletteStore;
let recognitionPreferences: RecognitionPreferenceStore;
let shortcutPreferences: ShortcutPreferenceStore;
let recordingPreferences: RecordingPreferenceStore;
let appearancePreferences: AppearancePreferenceStore;
let localePreferences: LocalePreferenceStore;
let appPreferences: AppPreferenceStore;
let updatePreferences: UpdatePreferenceStore;
let updates: UpdateService;
let logFile = '';
let desktopMask: DesktopMask;
let recordingScreen: RecordingScreen;
let recordingScreenSource: string | undefined;
let recordingScreenCursorFree = false;
let recordedDisplays = '';
let recordingCapture: Rect | undefined;
let recordingAnnotationsEnabled = false;
let recordingAnnotating = false;
let maskDesktop = false;
const desktopShell = new DesktopShell();
let quitting = false;
let historyWarning: string | undefined;
let historyTimer: NodeJS.Timeout | undefined;
const maxBytes = 50 * 1024 * 1024;

async function listRecordings() {
  const [flat, projects] = await Promise.all([recordings.list(), recordingProjects.list()]);
  const adopted = new Set(projects.map(project => project.id));
  return [...flat.filter(clip => !adopted.has(clip.id)), ...projects].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
async function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest('hex');
}
function recordingFps(value: unknown): 15 | 30 | 60 {
  const [numerator, denominator] = String(value ?? '').split('/').map(Number);
  const rate = denominator ? numerator / denominator : numerator;
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('无法读取旧录屏帧率');
  return ([15, 30, 60] as const).reduce((best, option) => Math.abs(option - rate) < Math.abs(best - rate) ? option : best, 15);
}
async function probeLegacyRecording(path: string): Promise<{ width: number; height: number; fps: 15 | 30 | 60 }> {
  const text = await runMediaProcess(mediaProbe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_streams', '-of', 'json', path],
    { cancelled: () => false, terminate: () => undefined }, { timeout: 15000 });
  const data: unknown = JSON.parse(text);
  if (!data || typeof data !== 'object' || !('streams' in data) || !Array.isArray(data.streams)) throw new Error('无法读取旧录屏元数据');
  const stream: unknown = data.streams.find((entry: unknown) => entry && typeof entry === 'object' && 'codec_type' in entry && entry.codec_type === 'video');
  if (!stream || typeof stream !== 'object') throw new Error('旧录屏不包含视频轨道');
  const width = 'width' in stream ? Number(stream.width) : NaN, height = 'height' in stream ? Number(stream.height) : NaN;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error('无法读取旧录屏尺寸');
  return { width, height, fps: recordingFps('r_frame_rate' in stream ? stream.r_frame_rate : undefined) };
}
async function probeImportedMedia(path: string): Promise<{ durationMs: number; width: number; height: number; fps: 15 | 30 | 60; hasAudio: boolean }> {
  const text = await runMediaProcess(mediaProbe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_streams', '-show_format', '-of', 'json', path],
    { cancelled: () => false, terminate: () => undefined }, { timeout: 30000 });
  const data: unknown = JSON.parse(text);
  if (!data || typeof data !== 'object' || !('streams' in data) || !Array.isArray(data.streams) || !('format' in data)) throw new Error('无法读取导入视频元数据');
  const video = data.streams.find((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object' && 'codec_type' in entry && entry.codec_type === 'video');
  if (!video) throw new Error('导入文件不包含视频轨道');
  if (!['h264', 'vp8', 'vp9'].includes(String(video.codec_name))) throw new Error(`暂不支持 ${String(video.codec_name ?? '未知')} 视频编码`);
  const width = Number(video.width), height = Number(video.height);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 16_000_000) throw new Error('导入视频尺寸超出 8192 像素或 1600 万像素上限');
  const format = data.format as Record<string, unknown>, seconds = Number(format.duration ?? video.duration);
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('无法读取导入视频时长');
  const durationMs = Math.round(seconds * 1000);
  if (durationMs > MAX_IMPORTED_VIDEO_MS) throw new Error('导入视频最长 3 小时');
  const hasAudio = data.streams.some((entry: unknown) => !!entry && typeof entry === 'object' && 'codec_type' in entry && entry.codec_type === 'audio');
  return { durationMs, width, height, fps: recordingFps(video.r_frame_rate), hasAudio };
}
async function recordingPath(id: string) {
  return await recordingProjects.has(id) ? recordingProjects.assetPath(id, 'master') : recordings.videoPath(id);
}
async function recordingClip(id: string): Promise<RecordingClip> {
  const clip = (await listRecordings()).find(clip => clip.id === id);
  if (!clip) throw new Error('本地录屏已删除或不存在；浮窗原片副本仍可保存或拖出');
  return clip;
}
function checkRecordingQuickAccess(automatic: boolean): void {
  if (capturing || recordingGrant || beginningRecording || recordingWriter || (!automatic && (recordingActive || recordingDesktop))) throw new Error('请先结束当前截图或录制，再发送或打开录屏');
}
function checkQuickRestore(): void {
  if (capturing || recordingActive || recordingGrant || recordingDesktop || beginningRecording || recordingWriter || autoScroll || stoppingScroll) throw new Error('请先结束当前截图或录制，再恢复快捷浮窗');
}
async function publishRecordingQuickAccess(clip: RecordingClip): Promise<RecordingClip> {
  notifyRecordings();
  if (!quickAccess.recordingEnabled) return clip;
  try { await desktopTools.recordingQuickAccess(clip, await recordingPath(clip.id), true); return clip; }
  catch (error) {
    console.error('[EasyShot:record-quick-access]', error);
    return { ...clip, quickAccessError: `录屏已保留，但快捷浮窗失败：${error instanceof Error ? error.message : '无法创建录屏浮窗'}` };
  }
}
async function beginRecording(editable: boolean, setup?: unknown) {
  if (beginningRecording || recordingWriter) throw new Error('已有录制正在进行');
  beginningRecording = true;
  try {
    if (editable) {
      const parsed = parseRecordingProjectSetup(setup);
      if (parsed.cursorCapture && (!recordingScreenCursorFree || recordingScreenSource !== activeSourceId || !recordingActive)) throw new Error('独立光标项目必须来自已授权的无光标屏幕采集');
      setup = parsed;
    }
    const id = editable ? await recordingProjects.begin(setup) : await recordings.begin();
    recordingWriter = { id, editable }; return id;
  } finally { beginningRecording = false; }
}
function externalRecordingPath(path: string): string {
  const inData = relative(resolve(app.getPath('userData')), resolve(path));
  if (!inData.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) && inData !== '..' && !isAbsolute(inData)) throw new Error('请将导出文件保存在应用数据目录之外，避免覆盖原始素材');
  return path;
}
function releaseTimelinePreview(token?: string): Promise<void> {
  if (token !== undefined) recordingId(token);
  const release = async () => {
    const preview = timelinePreview;
    if (!preview || (token !== undefined && token !== preview.id)) return;
    try { await unlink(preview.path); }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
    await rmdir(preview.directory);
    if (timelinePreview === preview) timelinePreview = undefined;
  };
  previewRelease = previewRelease.then(release, release);
  return previewRelease;
}
function validateBackground(value: unknown) {
  const image = parseBackgroundImage(value), decoded = nativeImage.createFromDataURL(image.source);
  const size = decoded.getSize();
  if (decoded.isEmpty() || size.width !== image.width || size.height !== image.height) throw new Error('背景 PNG 无法解码或尺寸与声明不符');
  return image;
}
async function timelineInput(id: unknown, value: unknown, revision: unknown) {
  const project = await recordingProjects.load(stringId(id));
  if (!Number.isSafeInteger(revision) || revision !== project.revision) throw new Error('录屏编辑版本已变化，请重新打开项目');
  const timeline = parseRecordingTimeline(value, project.durationMs, !!project.assets?.camera, project.events, project.cursorCapture);
  const overlays = timeline.videoOverlays === undefined ? undefined : await Promise.all(timeline.videoOverlays.map(async layer => ({ path: await recordingProjects.videoOverlayPath(project.id, layer.asset.fileName) })));
  const postSize = recordingPostSize(project.video, timeline.crop, timeline.geometry);
  if (timeline.composition) recordingCompositionLayout(timeline.composition, postSize);
  if (timeline.composition?.frame.image) validateBackground(timeline.composition.frame.image);
  const music = timeline.audio?.music ? await recordingProjects.musicPath(project.id, timeline.audio.music.asset) : undefined;
  const voiceover = timeline.audio?.voiceover ? await recordingProjects.musicPath(project.id, timeline.audio.voiceover.asset) : undefined;
  if (project.sources) {
    const members: RecordingCompoundMember[] = [];
    for (const source of project.sources) {
      const member = await recordingProjects.load(source.id);
      members.push({ source: await recordingProjects.assetPath(source.id, source.role), durationMs: source.durationMs, video: member.video });
    }
    return { project, input: { members, music, voiceover, ...(overlays ? { overlays } : {}), video: project.video, events: project.events, timeline } };
  }
  const source = await recordingProjects.assetPath(project.id, timeline.source);
  const camera = timeline.source === 'screen' && timeline.camera.visible ? await recordingProjects.assetPath(project.id, 'camera') : undefined;
  return { project, input: { source, camera, music, voiceover, ...(overlays ? { overlays } : {}), video: project.video, events: project.events, timeline, cursorCapture: project.cursorCapture } };
}
function checkTimelineCancellation() {
  if (timelineCancelled || quitting) throw new Error('时间线渲染已取消');
}
async function withTimelineTask<T>(operation: () => Promise<T>): Promise<T> {
  if (exporting || quitting) throw new Error('已有视频导出或预览任务正在进行');
  exporting = true;timelineCancelled = false;
  const task = operation();timelineJob = task;
  try { return await task; }
  finally { timelineJob = undefined;exporting = false; }
}
async function probeVideoOverlay(file: string): Promise<{ durationMs: number; width: number; height: number }> {
  const data: unknown = JSON.parse(await runMediaProcess(mediaProbe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file],
    { cancelled: () => timelineCancelled, terminate: value => { musicProbeTermination = value; } }, { timeout: 15000 }));
  checkTimelineCancellation();
  const stream = data && typeof data === 'object' && 'streams' in data && Array.isArray(data.streams) ? data.streams.find((value: unknown) => value && typeof value === 'object' && 'codec_type' in value && value.codec_type === 'video') as { width?: unknown; height?: unknown } | undefined : undefined;
  const duration = data && typeof data === 'object' && 'format' in data && data.format && typeof data.format === 'object' && 'duration' in data.format ? Math.round(Number(data.format.duration) * 1000) : NaN;
  if (!stream || !Number.isInteger(stream.width) || !Number.isInteger(stream.height) || Number(stream.width) < 1 || Number(stream.height) < 1
    || Number(stream.width) > 8192 || Number(stream.height) > 8192 || !Number.isFinite(duration) || duration < 100 || duration > 30 * 60 * 1000) throw new Error('视频叠加缺少有效的画面或时长');
  return { durationMs: duration, width: Number(stream.width), height: Number(stream.height) };
}
async function probeMusic(file: string): Promise<number> {
  const text = await runMediaProcess(mediaProbe, ['-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_streams', '-show_format', '-of', 'json', file],
    { cancelled: () => timelineCancelled, terminate: value => { musicProbeTermination = value; } }, { timeout: 15000 });
  checkTimelineCancellation();
  const data: unknown = JSON.parse(text);
  if (!data || typeof data !== 'object' || !('streams' in data) || !Array.isArray(data.streams)
    || !('format' in data) || !data.format || typeof data.format !== 'object' || !('duration' in data.format)) throw new Error('配乐必须包含支持的 WAV PCM、MP3 或 AAC 音轨');
  const audio: unknown = data.streams.find((s: unknown) => s && typeof s === 'object' && 'codec_type' in s && s.codec_type === 'audio');
  if (!audio || typeof audio !== 'object' || !('codec_name' in audio) || typeof audio.codec_name !== 'string'
    || !['pcm_s16le', 'pcm_s24le', 'pcm_f32le', 'mp3', 'aac'].includes(audio.codec_name)) throw new Error('配乐必须包含支持的 WAV PCM、MP3 或 AAC 音轨');
  if (!('channels' in audio) || (audio.channels !== 1 && audio.channels !== 2)) throw new Error('配乐须为单声道或双声道音轨');
  const duration = Math.round(Number(data.format.duration) * 1000);
  if (!Number.isFinite(duration) || duration < 100 || duration > 30 * 60 * 1000) throw new Error('配乐时长须为 0.1 秒至 30 分钟');
  return duration;
}
async function recordingMediaResponse(path: string, request: Request) {
  const size = (await stat(path)).size, range = request.method === 'GET' ? request.headers.get('range') : null;
  const unsatisfied = () => new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Content-Length': '0', 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': 'null' } });
  let start = 0, end = size - 1;
  if (range !== null) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
    if (!match || (!match[1] && !match[2])) return unsatisfied();
    if (match[1]) {
      start = Number(match[1]);
      const requestedEnd = match[2] ? Number(match[2]) : end;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || start < 0 || start >= size || requestedEnd < start) return unsatisfied();
      end = Math.min(requestedEnd, end);
    } else {
      const suffix = Number(match[2]);
      if (!Number.isSafeInteger(suffix) || suffix <= 0 || !size) return unsatisfied();
      start = Math.max(0, size - suffix);
    }
  }
  const forwarded = new Headers(request.headers);
  if (range !== null) forwarded.set('Range', `bytes=${start}-${end}`);
  else forwarded.delete('Range');
  const response = await net.fetch(pathToFileURL(path).href, { method: request.method, headers: forwarded });
  if (!response.ok) throw new Error(`录屏素材读取失败：HTTP ${response.status}`);
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', 'null');
  headers.set('Access-Control-Expose-Headers','Content-Range, Accept-Ranges');
  headers.set('Accept-Ranges', 'bytes'); headers.set('Content-Length', String(Math.max(0, end - start + 1)));
  if (range !== null) headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  else headers.delete('Content-Range');
  if (!headers.get('content-type') || headers.get('content-type') === 'application/octet-stream') {
    const handle = await open(path, 'r');
    try {
      const header = Buffer.alloc(12), { bytesRead } = await handle.read(header, 0, header.length, 0);
      if (bytesRead >= 4 && header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3) headers.set('Content-Type', 'video/webm');
      else if (bytesRead >= 8 && header.subarray(4, 8).toString('ascii') === 'ftyp') headers.set('Content-Type', 'video/mp4');
    } finally { await handle.close(); }
  }
  return new Response(response.body, { status: range === null ? 200 : 206, headers });
}

// A pinned history panel keeps itself current, so the change broadcasts reach every window; the
// renderer surfaces are the only listeners.
function notifyHistory(warning?: string): void {
  historyWarning = warning;
  for (const target of BrowserWindow.getAllWindows()) if (!target.isDestroyed()) target.webContents.send('easyshot:history-changed', warning);
}

function notifyRecordings(): void {
  for (const target of BrowserWindow.getAllWindows()) if (!target.isDestroyed()) target.webContents.send('easyshot:recordings-changed');
}

async function maintainHistory(): Promise<HistoryMaintenance> {
  try {
    const result = await store.maintain();
    if (result.removedCount || result.pendingCount || result.warning !== historyWarning) notifyHistory(result.warning);
    return result;
  } catch (error) {
    console.error('[EasyShot:history-maintenance]', error);
    notifyHistory(`历史自动清理失败：${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

app.setName('EasyShot');
// Every capture is stamped sRGB on the way out, so the pixels must be sRGB on the way in too.
// Without this a P3 or HDR panel hands Chromium frames in its own colour space and a screenshot of
// that screen comes back brighter and more saturated than the desktop it was taken from.
app.commandLine.appendSwitch('force-color-profile', 'srgb');
if (!app.isPackaged && process.env.EASYSHOT_DATA_DIR) app.setPath('userData', process.env.EASYSHOT_DATA_DIR);
const primaryInstance = !app.isPackaged || app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
app.on('second-instance', () => { if (window && !window.isDestroyed()) { window.show(); window.focus(); } });
protocol.registerSchemesAsPrivileged([{ scheme: 'easyshot-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }]);

function validateImage(image: NativeImage): NativeImage {
  const { width, height } = image.getSize();
  if (image.isEmpty() || width < 1 || height < 1) throw new Error('无法读取图片，请使用有效的 PNG、JPEG 或 WebP 图片');
  if (width * height > 80_000_000) throw new Error('图片超过 8000 万像素，请缩小后重试');
  return image;
}

function sameRect(a: Rect, b: Rect): boolean {
  return Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1;
}

// A drag on the window picker is in display coordinates. The window frame's own pixels start at its
// viewport, which excludes the borders that make bounds differ from the captured image.
function windowLocalRect(rect: Rect, viewport: Rect): Rect {
  const left = Math.max(0, Math.floor(rect.x)), top = Math.max(0, Math.floor(rect.y));
  const right = Math.min(viewport.width, Math.ceil(rect.x + rect.width)), bottom = Math.min(viewport.height, Math.ceil(rect.y + rect.height));
  if (right - left < 1 || bottom - top < 1) throw new Error('滚动区域必须位于所选窗口内，请重新选择窗口或缩小区域');
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function pngFromData(value: unknown): NativeImage {
  if (typeof value !== 'string' || !value.startsWith('data:image/png;base64,') || value.length > maxBytes * 1.4) {
    throw new Error('导出图片格式无效或超过 50 MB');
  }
  return validateImage(nativeImage.createFromDataURL(value));
}

function stringId(value: unknown): string {
  if (typeof value !== 'string' || !value.length || value.length > 300) throw new Error('无效的截图标识');
  return value;
}

// A library drag carries the names the user sees, because the drop target prints them; the ids alone
// would land as content hashes in the other application.
function parseHistoryDragItems(value: unknown): { id: string; name: string }[] {
  if (!Array.isArray(value) || !value.length) throw new Error('无效的拖拽图片数量');
  if (value.length > 40) throw new Error('一次最多拖出 40 张截图，请减少选择后重试');
  return value.map(item => {
    const { id, name } = (item ?? {}) as { id?: unknown; name?: unknown };
    if (typeof id !== 'string' || !id) throw new Error('无效的拖拽图片标识');
    return { id, name: typeof name === 'string' ? name : '' };
  });
}

function parseHistoryCards(value: unknown): { kind: 'image' | 'recording'; id: string }[] {
  if (!Array.isArray(value) || !value.length || value.length > 500) throw new Error('无效的历史条目列表');
  return value.map(card => {
    const { kind, id } = (card ?? {}) as { kind?: unknown; id?: unknown };
    if ((kind !== 'image' && kind !== 'recording') || typeof id !== 'string' || !id) throw new Error('无效的历史条目');
    return { kind, id };
  });
}

// Deleting a recording is not one unlink: a project owns its sources and either preview may be holding
// files open, so every delete path goes through here.
async function removeRecordingEntry(id: string): Promise<void> {
  if (exporting) throw new Error('请先完成或取消视频导出');
  if (timelinePreview?.projectId === id) await releaseTimelinePreview();
  if (await recordingProjects.has(id)) await recordingProjects.remove(id);
  else await recordings.remove(id);
}

// A request that lost a race with an explicit stop, finish or cancel — or that arrived while the app
// was already shutting down. The renderer aborted its own loop, so these must not be logged as
// failures: every ordinary stop would otherwise bury the errors that matter.
class CancelledError extends Error {
  constructor(message: string) { super(message); this.name = 'CancelledError'; }
}

// Quick-access and history panels can outlive the main window: a click may land while the app is
// shutting down, and asking a destroyed window to show itself or receive IPC throws
// "Object has been destroyed". Answering through these helpers turns that into a quiet cancellation.
function liveMainWindow(): BrowserWindow | undefined {
  return window && !quitting && !window.isDestroyed() ? window : undefined;
}
function showMain(): BrowserWindow {
  const main = liveMainWindow();
  if (!main) throw new CancelledError('EasyShot 正在退出，主窗口已关闭');
  if (main.isMinimized()) main.restore();
  main.show(); main.focus();
  return main;
}

function handle<T>(channel: string, action: (...args: unknown[]) => Promise<T> | T, allowToolSender?: (event: IpcMainInvokeEvent) => boolean): void {
  ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<Result<T>> => {
    try {
      const main = liveMainWindow();
      // Reading `webContents` of a destroyed window throws, so the liveness check has to come first.
      if (!main || ((event.sender !== main.webContents || event.senderFrame !== main.webContents.mainFrame) && !allowToolSender?.(event))) {
        if (!main) throw new CancelledError('EasyShot 正在退出，主窗口已关闭');
        throw new Error('拒绝来自未知页面的请求');
      }
      return { ok: true, value: await action(...args) };
    } catch (error) {
      if (!(error instanceof CancelledError)) console.error(`[EasyShot:${channel}]`, error);
      return { ok: false, error: error instanceof Error ? error.message : '操作失败，请重试并查看应用日志' };
    }
  });
}

function isAppSender(event: IpcMainInvokeEvent): boolean {
  const sender = event.senderFrame;
  if (event.sender === window.webContents && sender === window.webContents.mainFrame) return true;
  return [...recognitionWindows].some(viewer => !viewer.isDestroyed()
    && event.sender === viewer.webContents && sender === viewer.webContents.mainFrame);
}

function viewerHandle<T>(channel: string, action: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<T> | T): void {
  ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<Result<T>> => {
    try {
      if (!isAppSender(event)) throw new Error('拒绝来自未知页面的请求');
      return { ok: true, value: await action(event, ...args) };
    } catch (error) {
      console.error(`[EasyShot:${channel}]`, error);
      return { ok: false, error: error instanceof Error ? error.message : '操作失败，请重试并查看应用日志' };
    }
  });
}

async function automaticSave(png: Buffer, preferences: AppPreferences, date = new Date()): Promise<string> {
  const directory = app.getPath('pictures');
  const base = fileNameFor(preferences.naming.template, 'image', { image: t('截图'), recording: t('录屏') }, date);
  for (let index = 1; index < 1000; index++) {
    const path = join(directory, `${base}${index === 1 ? '' : `-${index}`}.png`);
    try { await writeFile(path, png, { flag: 'wx', mode: 0o600 }); inbox?.markOwnWrite(path); return path; }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error; }
  }
  throw new Error('同名截图过多，请更换命名模板');
}

// Writing the PNG into local history is the step every document shares, so it is kept apart from the
// after-capture side effects: a whiteboard is stored exactly like a capture, but a blank page must not
// overwrite the clipboard or land in the pictures folder.
async function storeImage(image: NativeImage, name: string): Promise<{ capture: Capture; png: Buffer }> {
  const png = tagSrgb(image.toPNG());
  if (png.length > maxBytes) throw new Error('图片超过 50 MB，请缩小后重试');
  const record = await store.add(png, { name, ...image.getSize() });
  notifyHistory(record.historyWarning);
  return { png, capture: { ...record, dataUrl: `data:image/png;base64,${png.toString('base64')}` } };
}

async function retain(image: NativeImage, name: string, automaticQuickAccess = false, displayId?: number, flightFrom?: Rect): Promise<Capture> {
  validateImage(image);
  const { capture: stored, png } = await storeImage(image, name);
  const preferences = await appPreferences.get(), after = preferences.afterCapture;
  let quickAccessError: string | undefined, actionWarning: string | undefined, quickAccessShown = false, autoCopied = false, autoSaved: string | undefined;
  if (after.copyToClipboard) {
    try { await copyPng(image); autoCopied = true; }
    catch (error) { console.error('[EasyShot:auto-copy]', error); actionWarning = `截图已保留，但复制失败：${error instanceof Error ? error.message : '无法写入剪贴板'}`; }
  }
  if (after.saveAutomatically) {
    try { autoSaved = await automaticSave(png, preferences); }
    catch (error) { console.error('[EasyShot:auto-save]', error); actionWarning = `截图已保留，但自动保存失败：${error instanceof Error ? error.message : '无法写入图片文件夹'}`; }
  }
  if (automaticQuickAccess && after.showQuickAccess && quickAccess.enabled) {
    try { await desktopTools.quickAccess(image, name, 'original', stored.id, true, displayId, flightFrom); quickAccessShown = true; }
    catch (error) {
      console.error('[EasyShot:quick-capture]', error);
      quickAccessError = `截图已保留，但快捷浮窗失败：${error instanceof Error ? error.message : '无法创建浮窗'}`;
    }
  }
  return {
    ...stored,
    ...(quickAccessShown ? { quickAccess: true } : {}), ...(quickAccessError ? { quickAccessError } : {}),
    ...(actionWarning ? { actionWarning } : {}), ...(autoCopied ? { autoCopied: true } : {}), ...(autoSaved ? { autoSaved } : {}),
  };
}

// A whiteboard is a blank page the annotation tools draw on, so it is sized to the display the window
// sits on: a stroke then carries the same weight it would on a screenshot of that screen. Storing it
// in history keeps re-opening, Quick Access and deletion working exactly as they do for a capture.
async function retainWhiteboard(): Promise<Capture> {
  const display = window && !window.isDestroyed() ? screen.getDisplayMatching(window.getBounds()) : screen.getPrimaryDisplay();
  const width = Math.round(display.bounds.width * display.scaleFactor);
  const height = Math.round(display.bounds.height * display.scaleFactor);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) throw new Error('无法读取当前屏幕尺寸');
  if (width > 8192 || height > 8192 || width * height > 40_000_000) throw new Error('当前屏幕尺寸超出白板范围（单边最多 8192 像素）');
  // BGRA premultiplied, so every byte at 255 is opaque white — the page the editor expects.
  const image = nativeImage.createFromBitmap(Buffer.alloc(width * height * 4, 0xff), { width, height });
  if (image.isEmpty()) throw new Error('无法创建白板画布');
  return (await storeImage(image, t('白板'))).capture;
}

async function retainInbox(png: Buffer, name: string): Promise<void> {
  await retain(validateImage(nativeImage.createFromBuffer(png)), name, true);
}

function privacyHost(): string {
  // TCC matches the grant against the bundle that is actually running, so name that one instead
  // of always saying "EasyShot": in development the host is the signed dev Electron bundle, and
  // toggling the packaged app in System Settings does nothing for it.
  return app.isPackaged ? 'EasyShot' : 'EasyShot Dev';
}

let screenRequestSent = false;

// Who launched us decides who macOS asks about: TCC resolves a grant against the "responsible
// process", and for `npm start` that is the terminal or IDE, not the Electron bundle. Without this
// the app only ever sees "denied" and points the user at an entry that was never consulted.
function ancestorChain(): string[] {
  const chain: string[] = [];
  let pid = process.ppid;
  for (let depth = 0; depth < 6 && pid > 1; depth += 1) {
    try {
      const row = execFileSync('ps', ['-o', 'ppid=,comm=', '-p', String(pid)], { encoding: 'utf8' }).trim();
      const match = /^(\d+)\s+(.+)$/.exec(row);
      if (!match) break;
      chain.push(match[2]);
      pid = Number(match[1]);
    } catch { break; }
  }
  return chain;
}

function requestScreenAccess(): void {
  // One request per run: repeating it does not prompt again, it only spawns extra helpers.
  if (screenRequestSent) return;
  screenRequestSent = true;
  // getMediaAccessStatus only reads the decision; it never asks. macOS creates the Screen
  // Recording entry for a bundle the first time that bundle actually requests access, so an
  // app that only ever reports "denied" can stay denied forever — the user never gets an entry
  // to toggle. Fire the real request so the system prompt (and the list entry) appears.
  execFile(helperPath('input'), ['--request-screen'], { timeout: 5000, windowsHide: true }, (error, stdout) => {
    // Recent macOS answers this preflight without showing anything, so the result is logged
    // rather than assumed: it tells whether the system registered the bundle at all.
    if (error) console.error('[EasyShot:screen-request]', error.message);
    else console.log('[EasyShot:screen-request]', String(stdout).trim());
  });
}

function checkCapturePermission(): void {
  if (process.platform !== 'darwin') return;
  const permission = systemPreferences.getMediaAccessStatus('screen');
  if (permission === 'denied' || permission === 'restricted') {
    requestScreenAccess();
    const host = privacyHost();
    // macOS has no inline dialog for this permission any more: the API only records the request,
    // the user has to add the app to the pane by hand. Say which file to pick, because the bundle
    // is named Electron.app on disk while the grant is listed under its display name.
    throw new Error(`需要屏幕录制权限。请打开「系统设置 → 隐私与安全性 → 屏幕录制」，点 + 添加 ${app.isPackaged ? 'EasyShot' : 'node_modules/electron/dist/Electron.app'}${app.isPackaged ? '' : `（列表里显示为 ${host}）`}，打开开关后重启应用。`);
  }
}

function withDesktopMask<T>(take: () => Promise<T>): Promise<T> {
  return maskDesktop ? desktopMask.capture(take) : take();
}

function desktopSources(options: Electron.SourcesOptions): ReturnType<typeof desktopCapturer.getSources> {
  return withDesktopMask(() => desktopCapturer.getSources(options));
}

interface ScreenFrame { display: Electron.Display; image: NativeImage; source: Electron.DesktopCapturerSource }

// Chromium does not honour a thumbnail box as a maximum: it rescales every screen frame to *fit*
// the box with the aspect ratio preserved. Measured on a 1920x1200 screen, a 1px black/white grille
// comes back 255,0,255,0 at a 1:1 request, and 0,125,253,127 (interpolated) at a 2x request.
// So one box shared by the whole desktop — max width x max height — silently upscales every display
// that is not the largest in both dimensions, and the full-screen overlay that shows that frame makes
// the entire desktop look soft until the next capture happens to land on the largest display.
// Ask each display for its own pixel size instead, one request per distinct size (usually one or two).
// The requests run one after another, so on a two-screen desktop the overlays show frames taken a few
// tens of milliseconds apart — invisible on a still desktop, and cheaper than a resampled frame.
async function captureScreenFrames(displays: readonly Electron.Display[], label: string): Promise<ScreenFrame[]> {
  const groups = screenCaptureSizes(displays), byId = new Map(displays.map(display => [display.id, display]));
  const captured = new Map<number, ScreenFrame>();
  await withDesktopMask(async () => {
    for (const { size, ids } of groups) {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
      for (const id of ids) {
        const display = byId.get(id);
        const source = display && sources.find(item => item.display_id === String(display.id));
        if (!display || !source || source.thumbnail.isEmpty()) throw new Error('无法匹配屏幕截图与显示器，请检查桌面会话或权限');
        const image = validateImage(source.thumbnail);
        logCaptureFrame(label, display, size, image);
        captured.set(display.id, { display, image, source });
      }
    }
  });
  return displays.map(display => {
    const frame = captured.get(display.id);
    if (!frame) throw new Error('无法匹配屏幕截图与显示器，请检查桌面会话或权限');
    return frame;
  });
}

// "The screenshot is brighter than my screen" can only be settled with the frame the capturer really
// returned: a returned size that differs from the request means Chromium scaled or clamped the frame,
// which is what happens on HDR and mixed-DPI desktops — and it is invisible from a screenshot alone.
// `native` is what the display actually has; when `requested` is wider or taller than that, the frame
// was upscaled and the overlay will look soft.
function logCaptureFrame(label: string, display: Electron.Display, requested: { width: number; height: number }, image: NativeImage): void {
  const { width, height } = image.getSize(), native = nativeDisplaySize(display);
  logDiagnostic(`[EasyShot:capture-frame] ${label}`, JSON.stringify({
    displayId: display.id, scaleFactor: display.scaleFactor,
    native: `${native.width}x${native.height}`,
    requested: `${requested.width}x${requested.height}`, returned: `${width}x${height}`,
    // Anything but an exact match means Chromium resampled the frame: the overlay will look soft.
    ...(width === native.width && height === native.height ? {} : { resampled: true }),
  }));
}

async function withCapture<T>(value: unknown, take: (options: Required<CaptureOptions>) => Promise<T>, restoreMain: (result: T | null) => boolean = () => true): Promise<T | null> {
  const options = value === undefined ? (await store.preferences()).capture : parseCaptureOptions(value);
  if (capturing || recordingActive || recordingGrant || autoScroll || stoppingScroll) throw new Error('正在截图或录制，请先完成当前操作');
  checkCapturePermission();
  capturing = true;
  const wasVisible = window.isVisible();
  const restorePins = desktopTools.hidePins();
  let result: T | null = null;
  try {
    perfMark(`capture:start mainVisible=${wasVisible}`);
    window.hide();
    if (!await desktopTools.wait(options.delaySeconds)) return null;
    await new Promise(resolve => setTimeout(resolve, 220));
    perfMark('capture:settled');
    checkCapturePermission();
    result = await take(options);
    return result;
  } finally {
    capturing = false;
    restorePins();
    if (wasVisible && restoreMain(result) && !window.isDestroyed() && !quitting) { window.show(); window.focus(); }
  }
}

async function listCaptureSources() {
  checkCapturePermission();
  const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: true });
  if (!sources.length) throw new Error('未发现可用的屏幕或窗口，请刷新来源或检查当前桌面会话');
  return sources.map(source => {
    const appIcon = sourceIconDataUrl(source.appIcon);
    return {
      id: source.id,
      name: source.name,
      kind: source.id.startsWith('screen:') ? 'screen' as const : 'window' as const,
      thumbnail: source.thumbnail.toDataURL(),
      ...(appIcon ? { appIcon } : {}),
    };
  });
}

async function captureSource(value: unknown, nativeSize?: { width: number; height: number }, options?: unknown): Promise<{ image: NativeImage; name: string; displayId?: number; flightFrom?: Rect } | null> {
  const id = stringId(value);
  if (!/^(screen|window):/.test(id)) throw new Error('无效的截图来源');
  return withCapture(options, async () => {
    const displays = screen.getAllDisplays();
    if (!displays.length) throw new Error('无法读取当前显示器');
    // A screen source has to be asked for at that display's own pixel size; asking one screen for the
    // whole desktop's largest box made Chromium upscale it (see captureScreenFrames).
    const target = id.startsWith('screen:') ? displays.find(display => String(display.id) === id.split(':')[1]) : undefined;
    const width = Math.max(...displays.map(display => Math.ceil(display.size.width * display.scaleFactor)));
    const height = Math.max(...displays.map(display => Math.ceil(display.size.height * display.scaleFactor)));
    const thumbnailSize = nativeSize ?? (target ? nativeDisplaySize(target) : { width, height });
    const sources = await desktopSources({
      types: [id.startsWith('screen:') ? 'screen' : 'window'], thumbnailSize,
    });
    const source = sources.find(item => item.id === id);
    if (!source || source.thumbnail.isEmpty()) throw new Error('截图来源已关闭或无法读取，请重新选择来源');
    const displayId = Number(source.display_id), display = displays.find(item => String(item.id) === source.display_id);
    if (Number.isInteger(displayId) && displayId > 0) lastCaptureDisplayId = displayId;
    if (display) logCaptureFrame('source', display, thumbnailSize, source.thumbnail);
    return {
      image: validateImage(source.thumbnail), name: source.name, displayId: displayId > 0 ? displayId : undefined,
      // A full-screen source has an exact rect; a window source does not expose one, so it skips the flight.
      ...(display && id.startsWith('screen:') ? { flightFrom: { ...display.bounds } } : {}),
    };
  });
}

async function captureRegion(value: unknown, recognition = false, repeat = false) {
  return withCapture(recognition ? parseCaptureOptions(undefined) : value, async options => {
    const displays = screen.getAllDisplays();
    if (!displays.length || displays.length > 16) throw new Error('无法读取有效显示器（最多支持 16 个）');
    const previous = lastRegion;
    const repeatedRect = repeat ? repeatSelection(previous, displays) : undefined;
    if (options.snapWindows && !supportsNativeDesktop()) throw new Error('当前平台尚不支持窗口边缘吸附，请关闭该选项');
    const windows = options.snapWindows && !repeat ? await scrollInput.windows() : [];
    // Repeat captures only the remembered display, so it must not be measured against the other screens.
    const needed = repeat ? displays.filter(display => display.id === previous?.displayId) : displays;
    perfMark('getSources:start');
    const frames = await captureScreenFrames(needed, repeat ? 'region-repeat' : 'region');
    perfMark('getSources:end');
    const selected = repeatedRect && previous ? {
      display: frames[0].display, rect: repeatedRect, aspect: previous.aspect,
      image: frames[0].image.crop(captureRegionPixels(repeatedRect, frames[0].display.bounds, frames[0].image.getSize(), previous.aspect)),
    } : await desktopTools.select(frames, options.aspect, windows);
    if (!selected) return null;
    const { image, display, rect, aspect } = selected;
    const current = screen.getAllDisplays().find(d => d.id === display.id);
    if (!current || current.scaleFactor !== display.scaleFactor
      || (['x', 'y', 'width', 'height'] as const).some(key => current.bounds[key] !== display.bounds[key])) throw new Error('显示器配置已变化，请重新框选');
    if (!recognition) {
      const flightFrom = { x: Math.round(display.bounds.x + rect.x), y: Math.round(display.bounds.y + rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
      const result = await retain(image, repeat ? '重复选区截图' : '区域截图', true, display.id, flightFrom);
      lastRegion = { displayId: display.id, viewport: { width: display.bounds.width, height: display.bounds.height }, rect: { ...rect }, aspect };
      return result;
    }

    const size = image.getSize();
    if (size.width * size.height > 20_000_000) throw new Error('文字识别最多支持 2000 万像素，请缩小框选区域');
    const png = image.toPNG();
    if (png.length > maxBytes) throw new Error('框选图片超过 50 MB，请缩小框选区域');
    return { dataUrl: `data:image/png;base64,${png.toString('base64')}`, ...size };
  }, recognition ? result => !(result as { dataUrl?: string } | null)?.dataUrl : result => !(result as Capture | null)?.quickAccess);
}

// Picking a colour is a screenshot with no delay: the eyedropper waits for the click, so a saved
// capture delay would only make the menu item feel broken.
async function pickColorFromScreen(): Promise<void> {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  await withCapture({ delaySeconds: 0 }, async () => {
    const sources = await desktopSources({ types: ['screen'], thumbnailSize: nativeDisplaySize(display) });
    const source = sources.find(item => item.display_id === String(display.id));
    if (!source) throw new Error('无法匹配屏幕截图与显示器，请检查屏幕录制权限');
    await desktopTools.pickColor({ display, image: validateImage(source.thumbnail) });
  });
}

// Vision compiles its text models on the first recognition of a new helper signature (~30 s), then
// keeps them cached. OCRing a text card in the background after launch spends that once, unseen,
// so the first real request is the ~0.3 s warm path instead of a 30 s freeze.
let ocrWarmupStarted = false;
function warmOcrEngine(): void {
  if (ocrWarmupStarted) return;
  ocrWarmupStarted = true;
  const timer = setTimeout(() => {
    void (async () => {
      try {
        const card = await readFile(join(dirname(helperPath('ocr')), 'ocr-warmup.png'));
        const started = Date.now();
        const warm = ocr.prewarm(helperPath('ocr'), card, (await recognitionPreferences.get()).languages);
        void warm?.then(() => logDiagnostic('[EasyShot:ocr-warm]', JSON.stringify({ ms: Date.now() - started })));
      } catch (error) {
        // A missing card only restores the old cold path; anything else is worth a log line.
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) console.error('[EasyShot:ocr-warm]', error);
      }
    })();
  }, 3000);
  timer.unref();
}

// Recognition is a detour: closing its result window leaves the desktop as the user left it.
// A fixed sheet keeps the window from jumping size between loading and result; long text scrolls.
const VIEWER_WIDTH = 360, VIEWER_HEIGHT = 400;

// Height of the editor's top toolbar (redesign.css), which has to stay reachable while the sheet is open.
const EDITOR_HEADER = 44;
// Breathing room between the editor toolbar and a sheet tucked inside it (matches the reference layout).
const SHEET_GAP = 36;

function besideWindow(source: BrowserWindow | null, width: number, height: number): Partial<{ x: number; y: number }> {
  if (!source || source.isDestroyed() || !source.isVisible()) return {};
  const bounds = source.getBounds();
  const { workArea } = screen.getDisplayMatching(bounds);
  const gap = 12;
  const right = bounds.x + bounds.width + gap, left = bounds.x - width - gap;
  // Prefer the free space outside the editor; when neither side has room, sit inside it flush with the
  // right edge instead of spilling past the page, starting under the toolbar so both stay usable.
  const outside = right + width <= workArea.x + workArea.width ? right
    : left >= workArea.x ? left
    : null;
  const x = outside ?? bounds.x + bounds.width - width;
  const y = Math.min(
    Math.max(outside === null ? bounds.y + EDITOR_HEADER + SHEET_GAP : bounds.y, workArea.y),
    workArea.y + workArea.height - height,
  );
  return { x, y };
}

function recognitionAnchor(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !recognitionWindows.has(focused)) return focused;
  return liveMainWindow() ?? null;
}

function openRecognitionViewer(kind: RecognitionKind, dataUrl: string, anchor: BrowserWindow | null = null): void {
  for (const existing of [...recognitionWindows]) if (!existing.isDestroyed()) existing.close();
  const uuid = randomUUID();
  recognitionJobs.set(uuid, { kind, dataUrl });
  const viewer = new BrowserWindow({
    width: VIEWER_WIDTH, height: VIEWER_HEIGHT, useContentSize: true, resizable: false, maximizable: false,
    // Opens beside the window that asked for it so the sheet never covers the image being edited.
    ...besideWindow(anchor, VIEWER_WIDTH, VIEWER_HEIGHT),
    // The result toolbar draws into the titlebar row, native traffic lights on macOS, standard frame elsewhere.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 16 } } : {}),
    title: kind === 'qr' ? '二维码识别结果' : '文字识别结果',
    webPreferences: { preload: join(here, '../preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  recognitionWindows.add(viewer);
  // Remember the window the sheet belongs to: pinning makes the sheet a child so it moves with it.
  if (anchor && !anchor.isDestroyed() && anchor.isVisible()) recognitionAnchors.set(viewer, anchor);
  registerAppearanceWindow(viewer);
  registerLocaleWindow(viewer);
  viewer.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  viewer.webContents.on('will-navigate', event => event.preventDefault());
  viewer.on('closed', () => {
    recognitionWindows.delete(viewer);
    recognitionAnchors.delete(viewer);
    recognitionJobs.delete(uuid);
  });
  void viewer.loadFile(join(here, '../../dist/index.html'), { query: { 'ocr-viewer': uuid } })
    .catch(() => { if (!viewer.isDestroyed()) viewer.destroy(); });
}

function endRecordingDesktop(): void {
  if (!recordingDesktop) return;
  recordingDesktop = false;
  recordedDisplays = '';
  desktopTools.setQuickAccessRecording(false);
  desktopTools.cancelRecordingCountdown();
  desktopTools.closeRecordingMonitor();
  desktopTools.closeRecordingCamera();
  desktopTools.closeRecordingAnnotation();
  desktopTools.closeRecordingDim();
  recordingAnnotationsEnabled = false;
  recordingAnnotating = false;
  recordingCapture = undefined;
  desktopShell.endRecordingControls();
  if (!window.isDestroyed() && !quitting) {
    if (window.isMinimized()) window.restore();
    window.show(); window.focus();
  }
}

async function recordingControl(action: RecordingControlAction): Promise<void> {
  if (!recordingDesktop || window.isDestroyed()) throw new Error('当前没有桌面录制任务');
  if (action === 'show') { if (window.isMinimized()) window.restore(); window.show(); window.focus(); return; }
  if (action === 'stop' || action === 'cancel') desktopTools.cancelRecordingCountdown();
  if (action === 'annotate') {
    if (!recordingAnnotationsEnabled) throw new Error('本次录制没有开启实时标注');
    if (process.platform === 'win32' && recordingCapture) await desktopTools.ensureRecordingAnnotation(recordingCapture);
    recordingAnnotating = await desktopTools.toggleRecordingAnnotation();
    return;
  }
  if (action === 'clear-annotations') {
    if (!recordingAnnotationsEnabled) throw new Error('本次录制没有开启实时标注');
    desktopTools.clearRecordingAnnotation();
    return;
  }
  window.webContents.send('easyshot:record-control', action);
}

async function copyPng(image: NativeImage): Promise<void> {
  const png = tagSrgb(image.toPNG());
  inbox?.markOwnCopy(png);
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })]);
}

async function copyRecording(path: string): Promise<void> {
  await copyRecordingFile(path, process.platform, {
    mac: async file => {
      await clipboard.write([new ClipboardItem({ 'electron application/osclipboard;format="public.file-url"': new Blob([pathToFileURL(file).href]) })]);
    },
    windows: async file => {
      const { stdout } = await exec(helperPath('desktop'), ['--copy-file', file], { timeout: 5000, windowsHide: true, maxBuffer: 8192 });
      const response: unknown = JSON.parse(stdout);
      if (!response || typeof response !== 'object' || !('copied' in response) || response.copied !== true) {
        throw new Error('无法将录屏文件复制到剪贴板');
      }
    },
  });
}

async function saveRecording(source: string, owner: BrowserWindow, preferredName?: string): Promise<string | null> {
  const candidate = extname(preferredName ?? source).slice(1).toLowerCase();
  const extension = ['mp4', 'mov', 'm4v', 'webm'].includes(candidate) ? candidate : 'webm';
  const label = extension.toUpperCase();
  const defaultName = preferredName
    ? basename(preferredName, extname(preferredName))
    : fileNameFor((await appPreferences.get()).naming.template, 'recording', { image: t('截图'), recording: t('录屏') });
  const result = await dialog.showSaveDialog(owner, {
    title: preferredName ? t('保存原始视频') : t('保存录屏'), defaultPath: join(app.getPath('videos'), `${defaultName}.${extension}`),
    filters: [{ name: t('{label} 视频', { label }), extensions: [extension] }],
  });
  if (result.canceled || !result.filePath) return null;
  const path = result.filePath.toLowerCase().endsWith(`.${extension}`) ? result.filePath : `${result.filePath}.${extension}`;
  externalRecordingPath(path);
  inbox?.markOwnWrite(path);
  await copyFile(source, path);
  return path;
}

async function savePngBytes(png: Buffer, owner: BrowserWindow): Promise<string | null> {
  const name = fileNameFor((await appPreferences.get()).naming.template, 'image', { image: t('截图'), recording: t('录屏') });
  const result = await dialog.showSaveDialog(owner, {
    title: t('保存 PNG'),
    defaultPath: join(app.getPath('pictures'), `${name}.png`),
    filters: [{ name: t('PNG 图片'), extensions: ['png'] }],
  });
  if (result.canceled || !result.filePath) return null;
  const path = result.filePath.toLowerCase().endsWith('.png') ? result.filePath : `${result.filePath}.png`;
  inbox?.markOwnWrite(path);
  await writeFile(path, tagSrgb(png));
  return path;
}

async function savePng(image: NativeImage, owner: BrowserWindow): Promise<string | null> {
  return savePngBytes(image.toPNG(), owner);
}

// `reveal` is false when the floating preview asked to finish: the renderer still has to compose,
// retain and open the long image, so the main window waits and appears already showing the editor
// instead of flashing the setup panel that was behind the preview.
async function stopAutoScroll(reveal = true): Promise<void> {
  if (stoppingScroll) return stoppingScroll;
  const session = autoScroll;
  if (!session) { await windowFrames?.stop(); await stopScrollStream(); return; }
  session.stopped = true;
  stoppingScroll = (async () => {
    try { if (!session.manual) await scrollInput.stop(); }
    finally {
      try {
        // A capture already in flight is allowed to finish: aborting it mid-flight turns an ordinary
        // "user pressed stop" into a rejected frame that both the renderer and the log then have to
        // special-case. The grace is bounded, so a hung native capture is still interrupted.
        await windowFrames?.stop(800);
        await stopScrollStream();
      }
      finally {
        desktopTools.closeScrollMonitor(); session.restorePins();
        if (autoScroll === session) autoScroll = undefined;
        if (session.visible && !window.isDestroyed() && !quitting) {
          if (reveal) { window.show(); window.focus(); }
          // A renderer that never reports back must not leave the app without a window; a finished
          // capture normally reveals long before this, with the editor already behind it.
          else setTimeout(() => {
            if (!quitting && !window.isDestroyed() && !window.isVisible()) { window.show(); window.focus(); }
          }, 30_000).unref();
        }
      }
    }
  })();
  try { await stoppingScroll; } finally { stoppingScroll = undefined; }
}

// A warm ScreenCaptureKit stream, scoped to the region that actually gets stitched, replaces the
// per-frame window capture on macOS. One window thumbnail costs seconds because Chromium renders
// every window on the desktop first; a stream is paid for once and afterwards a frame is a copy of
// pixels that are already on screen, which is what lets the sampling rate follow the user's scrolling
// instead of the capture path.
function streamGeometry(bounds: Rect, size: { width: number; height: number }, region: Rect) {
  const scaleX = size.width / bounds.width, scaleY = size.height / bounds.height;
  if (!(scaleX > 0) || !(scaleY > 0)) throw new Error('窗口像素尺寸无效');
  const rect = { x: bounds.x + region.x / scaleX, y: bounds.y + region.y / scaleY,
    width: region.width / scaleX, height: region.height / scaleY };
  const display = screen.getDisplayMatching({ x: Math.round(rect.x), y: Math.round(rect.y),
    width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) });
  // A region stream reads one display's surface: a region straddling two monitors has no single
  // surface to sample, and silently capturing half of it would misalign every later frame.
  if (rect.x < display.bounds.x - 1 || rect.y < display.bounds.y - 1
    || rect.x + rect.width > display.bounds.x + display.bounds.width + 1
    || rect.y + rect.height > display.bounds.y + display.bounds.height + 1) throw new Error('滚动区域必须位于同一台显示器内');
  return { display, rect };
}

async function startScrollStream(session: AutoScrollSession, region: Rect): Promise<void> {
  const bounds = session.bounds;
  if (process.platform !== 'darwin' || !bounds) throw new Error('当前平台不支持流式滚动取帧');
  if (region.width < 16 || region.height < 16) throw new Error('滚动区域过小');
  const { display, rect } = streamGeometry(bounds, { width: session.width, height: session.height }, region);
  await scrollFrames.stop().catch(() => {});
  await scrollFrames.start(await nativeDisplayId(String(display.id)), rect, { width: region.width, height: region.height });
  session.streamRegion = region;
  session.streamDisplay = String(display.id);
  // The crop is computed in three coordinate systems (window pixels, global points, display pixels).
  // They only agree on one display scale, so the numbers that produced it are logged together: a
  // frame that looks like the wrong part of the screen can be checked against them without a debugger.
  logDiagnostic('[EasyShot:scroll-stream]', JSON.stringify({ display: display.id, displayBounds: display.bounds, scale: display.scaleFactor,
    window: bounds, windowPixels: `${session.width}x${session.height}`, region, cropPoints: rect }));
}

/**
 * Saves what the matcher is actually looking at when a step fails. Two frames per session are enough
 * to tell a wrong crop from a page the matcher cannot read, and a picture answers that in one look
 * where a log line cannot.
 */
async function dumpScrollFrame(session: AutoScrollSession, reason: string): Promise<void> {
  const region = session.streamRegion;
  if (!region || (session.dumps ?? 0) >= 2) return;
  session.dumps = (session.dumps ?? 0) + 1;
  try {
    const png = await withScrollStream(() => scrollFrames.png({ width: region.width, height: region.height }));
    const directory = join(app.getPath('userData'), 'logs', 'frames');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, `scroll-${new Date().toISOString().replace(/[:.]/g, '-')}-${session.dumps}.png`);
    await writeFile(path, png, { mode: 0o600 });
    // The size of the dump is itself evidence: a flat region compresses to a few kilobytes, a page
    // of text to hundreds.
    logDiagnostic('[EasyShot:frame-dump]', JSON.stringify({ path, bytes: png.length, reason: reason.slice(0, 80) }));
  } catch (error) {
    logDiagnostic('[EasyShot:frame-dump]', JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  }
}

// The stream answers one request at a time, and a diagnostics dump must never surface in the capture
// loop as "a scrolling frame request is already running": both go through this queue instead.
let streamQueue: Promise<unknown> = Promise.resolve();
function withScrollStream<T>(task: () => Promise<T>): Promise<T> {
  const next = streamQueue.then(task, task);
  streamQueue = next.then(() => undefined, () => undefined);
  return next;
}

async function streamStill(region: Rect): Promise<NativeImage> {
  const image = nativeImage.createFromBuffer(await withScrollStream(() => scrollFrames.png({ width: region.width, height: region.height })));
  if (image.isEmpty()) throw new Error('滚动取帧画面无效');
  return image;
}

/**
 * Warms a stream over `region` (in window pixels) and returns that region's first image.
 * Returns undefined when streaming is not available, in which case the caller keeps the slower
 * per-window capture: a spanned display or a refused stream must not cost the user the capture.
 */
async function scopeScrollStream(session: AutoScrollSession, region: Rect): Promise<boolean> {
  try {
    await startScrollStream(session, region);
    return true;
  } catch (error) {
    logDiagnostic('[EasyShot:scroll-stream]', JSON.stringify({ fallback: 'window-capture', error: error instanceof Error ? error.message : String(error) }));
    await scrollFrames.stop().catch(() => {});
    session.streamRegion = undefined;
    session.streamDisplay = undefined;
    return false;
  }
}

/**
 * Moves the running stream to a new region without stopping it.
 *
 * The helper crops a whole-display stream in Core Image, so the region is just a parameter: changing
 * it costs one stdin line instead of another permission round trip and stream start, which was the
 * long pause between drawing the region and the preview appearing. A region on a different display
 * cannot be reached that way and falls back to a real restart.
 */
async function recropScrollStream(session: AutoScrollSession, region: Rect): Promise<boolean> {
  if (!session.streamRegion || !session.bounds) return scopeScrollStream(session, region);
  if (region.width < 16 || region.height < 16) return scopeScrollStream(session, region);
  try {
    const { display, rect } = streamGeometry(session.bounds, { width: session.width, height: session.height }, region);
    const id = String(display.id);
    if (session.streamDisplay !== id) return await scopeScrollStream(session, region);
    await scrollFrames.recrop(rect, { width: region.width, height: region.height });
    session.streamRegion = region;
    logDiagnostic('[EasyShot:scroll-stream]', JSON.stringify({ recrop: true, region, cropPoints: rect }));
    return true;
  } catch (error) {
    logDiagnostic('[EasyShot:scroll-stream]', JSON.stringify({ recrop: 'failed', error: error instanceof Error ? error.message : String(error) }));
    return await scopeScrollStream(session, region);
  }
}

async function beginScrollStream(session: AutoScrollSession, region: Rect): Promise<NativeImage | undefined> {
  return await scopeScrollStream(session, region) ? streamStill(region) : undefined;
}

async function stopScrollStream(): Promise<void> {
  try { await scrollFrames.stop(); }
  catch (error) { console.error('[EasyShot:scroll-stream]', error); }
}

/**
 * Feeds the floating monitor the viewport as it is captured.
 *
 * On Windows every sample is already a whole-window frame, so the preview is a downscaled crop of it
 * rather than another capture. The monitor keeps it above the stitched image only while frames keep
 * arriving, which is what makes a page that moves faster than the matcher look alive instead of stuck.
 */
function publishScrollLive(image: NativeImage, session: AutoScrollSession): void {
  const size = image.getSize();
  if (size.width < 1 || size.height < 1) return;
  let rect = { x: 0, y: 0, width: size.width, height: size.height };
  const selection = session.selection;
  if (selection) {
    const x = Math.max(0, Math.min(size.width - 1, Math.round(selection.x)));
    const y = Math.max(0, Math.min(size.height - 1, Math.round(selection.y)));
    const width = Math.min(size.width - x, Math.round(selection.width));
    const height = Math.min(size.height - y, Math.round(selection.height));
    if (width > 0 && height > 0) rect = { x, y, width, height };
  }
  // The floating panel is at most 300 × 520, the same budget the native macOS stream uses, so the
  // preview is never upscaled to fill it.
  const scale = Math.min(1, 300 / rect.width, 520 / rect.height);
  let preview = rect.x || rect.y || rect.width !== size.width || rect.height !== size.height ? image.crop(rect) : image;
  if (scale < 1) preview = preview.resize({ width: Math.max(1, Math.round(rect.width * scale)),
    height: Math.max(1, Math.round(rect.height * scale)), quality: 'good' });
  const previewSize = preview.getSize();
  desktopTools.updateScrollMonitorLive({ jpeg: preview.toJPEG(60), width: previewSize.width, height: previewSize.height });
}

async function autoFrame(): Promise<{ image: NativeImage; png?: Buffer; session: AutoScrollSession }> {
  const session = autoScroll;
  if (!session || session.stopped) throw new CancelledError('自动滚动任务已停止');
  checkCapturePermission();
  if (session.manual) {
    if (Date.now() >= session.deadline) throw new Error(`连续采集已达到 ${Math.round(autoScrollBudget / 60_000)} 分钟上限，已拼内容仍可完成并编辑`);
    const expected = session.bounds;
    // Reading the window position spawns a helper process, which used to happen on every single frame of
    // a continuous capture — the one place where the sampling rate has to keep up with a human. The
    // position only matters because the wheel events are posted at absolute screen coordinates, so a
    // check every 400 ms is enough to notice a window being dragged. Windows verifies the bounds inside
    // the capture worker on every frame, so reading them again here would only add a process to each sample.
    if (expected && process.platform !== 'win32' && Date.now() - (session.checkedAt ?? 0) >= 400) {
      session.checkedAt = Date.now();
      const bounds = await scrollInput.bounds(session.id.split(':')[1]);
      if ((['x', 'y', 'width', 'height'] as const).some(key => expected[key] !== bounds[key])) throw new Error('窗口位置或尺寸发生变化，请重新开始；已拼内容仍可完成并编辑');
    }
    if (session !== autoScroll || session.stopped) throw new CancelledError('连续采集任务已取消');
  }
  if (process.platform === 'win32') {
    let frame: Awaited<ReturnType<WindowFrames['frame']>>;
    try { frame = await windowFrames.frame(session.id, { width: session.width, height: session.height }, session.bounds); }
    catch (error) {
      // Stopping the lease aborts whatever capture is in flight. When that is what happened, the frame
      // failed because the caller asked it to, not because the capture did. The abort reason can also
      // surface just ahead of the session flag, so the stop message itself is treated the same way.
      if (session.stopped || autoScroll !== session || /窗口取帧已停止或取消/.test(error instanceof Error ? error.message : '')) {
        throw new CancelledError('自动滚动已停止');
      }
      throw error;
    }
    if (session !== autoScroll || session.stopped) throw new CancelledError('自动滚动任务已取消');
    // The native helper already produced the PNG; keeping the bytes avoids decoding and re-encoding the
    // full frame in the main process for every captured row.
    const image = validateImage(nativeImage.createFromBuffer(frame.png));
    // The preview is cosmetic: a monitor that closed mid-sample must not fail the frame that is
    // already in hand for stitching.
    try { publishScrollLive(image, session); }
    catch (error) { console.error('[EasyShot:scroll-live]', error); }
    return { image, png: frame.png, session };
  }
  const startedAt = Date.now();
  const sources = await desktopSources({ types: ['window'], thumbnailSize: { width: session.width, height: session.height } });
  if (session !== autoScroll || session.stopped) throw new CancelledError('自动滚动任务已取消');
  const source = sources.find(source => source.id === session.id);
  if (!source) throw new Error('目标窗口已关闭，请停止后重新选择');
  const image = validateImage(source.thumbnail), size = image.getSize();
  if (size.width !== session.width || size.height !== session.height) throw new Error('窗口截图尺寸发生变化，请重新开始');
  // One window frame is the whole cost of scrolling capture on macOS; a few samples are enough to tell a
  // slow capture path from a slow renderer, and the log stays readable for the rest of the session.
  const frames = (session.frames ?? 0) + 1; session.frames = frames;
  if (frames <= 5 || frames % 20 === 0) logDiagnostic('[EasyShot:frame]', JSON.stringify({ frame: frames, captureMs: Date.now() - startedAt, size: `${size.width}x${size.height}`, manual: !!session.manual }));
  return { image, session };
}

// A cheap fingerprint of a frame: enough to tell a capture that went stale from a page that simply
// did not move, without walking eighteen megabytes per frame.
/** Coarse luma range of a frame. `blank` here means the capture landed on a flat surface, which is
 *  the one failure the matcher reports as "no overlap" no matter how the page looks. */
function frameLuma(pixels: Buffer, width: number, height: number): { min: number; max: number; mean: number } {
  const rowBytes = width * 4, rowStep = Math.max(1, Math.floor(height / 64)), columnStep = Math.max(4, Math.floor(rowBytes / 64));
  let min = 255, max = 0, total = 0, count = 0;
  for (let y = 0; y < height; y += rowStep) {
    const base = y * rowBytes;
    for (let x = 0; x < rowBytes; x += columnStep) {
      const at = base + x, luma = (pixels[at]! * 77 + pixels[at + 1]! * 150 + pixels[at + 2]! * 29) >> 8;
      if (luma < min) min = luma;
      if (luma > max) max = luma;
      total += luma; count++;
    }
  }
  return { min, max, mean: count ? Math.round(total / count) : 0 };
}

function frameDigest(pixels: Buffer, width: number, height: number): string {
  let hash = 2166136261;
  const rowBytes = width * 4, rowStep = Math.max(1, Math.floor(height / 48)), columnStep = Math.max(4, Math.floor(rowBytes / 64));
  for (let y = 0; y < height; y += rowStep) {
    const base = y * rowBytes;
    for (let x = 0; x < rowBytes; x += columnStep) hash = Math.imul(hash ^ pixels[base + x]!, 16777619) >>> 0;
  }
  return hash.toString(16);
}

/** The newest streamed frame. It is already cropped to the session region, so no resampling or
 *  encoding stands between the capture and the matcher. */
async function streamFrame(): Promise<{ pixels: Buffer; width: number; height: number; session: AutoScrollSession }> {
  const session = autoScroll;
  if (!session || session.stopped) throw new CancelledError('自动滚动任务已停止');
  const region = session.streamRegion;
  if (!region) throw new Error('滚动取帧未开启');
  checkCapturePermission();
  if (session.manual) {
    if (Date.now() >= session.deadline) throw new Error(`连续采集已达到 ${Math.round(autoScrollBudget / 60_000)} 分钟上限，已拼内容仍可完成并编辑`);
    const expected = session.bounds;
    if (expected && Date.now() - (session.checkedAt ?? 0) >= 400) {
      session.checkedAt = Date.now();
      const bounds = await scrollInput.bounds(session.id.split(':')[1]);
      if ((['x', 'y', 'width', 'height'] as const).some(key => expected[key] !== bounds[key])) throw new Error('窗口位置或尺寸发生变化，请重新开始；已拼内容仍可完成并编辑');
    }
    if (session !== autoScroll || session.stopped) throw new CancelledError('连续采集任务已取消');
  }
  const startedAt = Date.now();
  const frame = await withScrollStream(() => scrollFrames.frame({ width: region.width, height: region.height }));
  if (session !== autoScroll || session.stopped) throw new CancelledError('自动滚动任务已取消');
  const frames = (session.frames ?? 0) + 1; session.frames = frames;
  if (frames <= 5 || frames % 20 === 0) {
    logDiagnostic('[EasyShot:frame]', JSON.stringify({ frame: frames, captureMs: Date.now() - startedAt, size: `${frame.width}x${frame.height}`,
      manual: !!session.manual, streamed: true, seq: frame.sequence, digest: frameDigest(frame.pixels, frame.width, frame.height),
      luma: frameLuma(frame.pixels, frame.width, frame.height) }));
  }
  return { pixels: frame.pixels, width: frame.width, height: frame.height, session };
}

function displaysKey(): string {
  return screen.getAllDisplays().map(display =>
    `${display.id}:${display.bounds.x},${display.bounds.y},${display.bounds.width},${display.bounds.height}:${display.workArea.x},${display.workArea.y},${display.workArea.width},${display.workArea.height}:${display.scaleFactor}`).join('|');
}

// The recorder and the desktop bar read one capability object, and the bar disables Independent cursor whenever
// independentCursor is missing from it, so both channels have to carry it.
function recordingCapabilities() {
  return { ...audioCapabilities(process.platform, process.getSystemVersion(), app.isPackaged),
    independentCursor: process.platform === 'win32' || (process.platform === 'darwin' && Number(process.getSystemVersion().split('.')[0]) >= 13) };
}

function publishAppPreferences(value: AppPreferences): void {
  if (!window.isDestroyed()) window.webContents.send('easyshot:app-preferences-changed', value);
}

async function diagnostics(): Promise<DiagnosticInfo> {
  const [captures, clips, locale, appearance] = await Promise.all([
    store.storage(), recordings.list().catch(() => []), Promise.resolve(localeState()), Promise.resolve(appearanceState()),
  ]);
  return {
    version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node,
    platform: process.platform, arch: process.arch, dataDir: app.getPath('userData'), logFile,
    locale: locale.locale, appearance: appearance.preference, captures, recordings: clips.length,
  };
}

async function currentSettingsBundle(): Promise<SettingsBundle> {
  const [appearance, locale, app, recognition, shortcuts, recording] = await Promise.all([
    appearancePreferences.get(), localePreferences.get(), appPreferences.get(),
    recognitionPreferences.get(), shortcutPreferences.get(), recordingPreferences.get(),
  ]);
  return {
    format: 'easyshot-settings', version: 1, exportedAt: new Date().toISOString(),
    appearance, locale, app,
    quickAccess: { enabled: quickAccess.enabled, recordingEnabled: quickAccess.recordingEnabled, preferences: quickAccess.preferences },
    recognition, shortcuts, recording, inbox: inbox.current,
  };
}

async function applySettingsBundle(bundle: SettingsBundle): Promise<void> {
  await appPreferences.save(bundle.app); publishAppPreferences(bundle.app);
  await appearancePreferences.save(bundle.appearance); applyAppearance(bundle.appearance);
  await localePreferences.save(bundle.locale); applyLocale(bundle.locale);
  await quickAccess.setPreferences(bundle.quickAccess.preferences);
  await quickAccess.setEnabled(bundle.quickAccess.enabled);
  await quickAccess.setRecordingEnabled(bundle.quickAccess.recordingEnabled);
  if (!bundle.quickAccess.enabled) desktopTools.closeQuickAccess('image');
  if (!bundle.quickAccess.recordingEnabled) desktopTools.closeQuickAccess('recording');
  desktopTools.quickPreferencesChanged();
  await recognitionPreferences.save(bundle.recognition);
  await shortcutPreferences.save(bundle.shortcuts, next => desktopShell.prepareShortcuts(next));
  await recordingPreferences.save(bundle.recording);
  await inbox.setPreferences(bundle.inbox);
}

function registerHandlers(): void {
  ipcMain.on('easyshot:appearance-snapshot', event => {
    try { checkAppearanceSender(event); event.returnValue = { ok: true, value: appearanceState() }; }
    catch (error) {
      console.error('[EasyShot:appearance-snapshot]', error);
      event.returnValue = { ok: false, error: error instanceof Error ? error.message : '外观初始化失败' };
    }
  });
  handle('easyshot:appearance', async () => applyAppearance(await appearancePreferences.get()));
  handle('easyshot:appearance-save', async value => applyAppearance(await appearancePreferences.save(value)));
  ipcMain.on('easyshot:locale-snapshot', event => {
    try { checkLocaleSender(event); event.returnValue = { ok: true, value: localeState() }; }
    catch (error) {
      console.error('[EasyShot:locale-snapshot]', error);
      event.returnValue = { ok: false, error: error instanceof Error ? error.message : '界面语言初始化失败' };
    }
  });
  handle('easyshot:locale', async () => applyLocale(await localePreferences.get()));
  handle('easyshot:locale-save', async value => applyLocale(await localePreferences.save(value)));
  const validateProject = (value: unknown) => {
    const project = parseProject(value);
    const size = pngFromData(project.document.source).getSize();
    if (size.width !== project.document.width || size.height !== project.document.height) throw new Error('项目原图尺寸与声明不一致');
    if (project.document.frame?.image) validateBackground(project.document.frame.image);
    return project;
  };
  handle('easyshot:background-import', async () => {
    const result = await dialog.showOpenDialog(window, { title: t('导入本地背景图片'), properties: ['openFile'], filters: [{ name: t('图片'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
    if (result.canceled) return null;
    const path = result.filePaths[0];
    if ((await stat(path)).size > maxBackgroundBytes) throw new Error('背景图片文件超过 8 MB');
    const bytes = await readFile(path);
    if (bytes.length > maxBackgroundBytes) throw new Error('背景图片文件超过 8 MB');
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
      return { encoding: 'webp' as const, source: `data:image/webp;base64,${bytes.toString('base64')}`, ...webpSize(bytes) };
    }
    const decoded = nativeImage.createFromBuffer(bytes), size = decoded.getSize();
    if (decoded.isEmpty() || !size.width || !size.height || size.width * size.height > maxBackgroundPixels) throw new Error('背景图片无效或超过 1600 万像素');
    const png = decoded.toPNG();
    if (png.length > maxBackgroundBytes) throw new Error('背景转换为 PNG 后超过 8 MB，请缩小图片');
    return { ...validateBackground({ source: `data:image/png;base64,${png.toString('base64')}`, ...size }), encoding: 'png' as const };
  });
  handle('easyshot:frame-presets', () => framePresets.list());
  handle('easyshot:frame-preset-save', (name, value) => {
    const frame = parseFrameStyle(value);
    if (frame.image) validateBackground(frame.image);
    return framePresets.save(name, frame);
  });
  handle('easyshot:frame-preset-delete', id => framePresets.remove(id));
  handle('easyshot:text-presets', () => textPresets.list());
  handle('easyshot:text-preset-save', (name, value) => textPresets.save(name, value));
  handle('easyshot:text-preset-delete', id => textPresets.remove(id));
  handle('easyshot:color-palette', () => colorPalette.list(), event => desktopTools.isRecordBarSender(event));
  handle('easyshot:color-palette-save', color => colorPalette.save(color), event => desktopTools.isRecordBarSender(event));
  handle('easyshot:color-palette-delete', color => colorPalette.remove(color), event => desktopTools.isRecordBarSender(event));
  handle('easyshot:project-open', async () => {
    const result = await dialog.showOpenDialog(window, { title: t('打开可编辑项目'), properties: ['openFile'], filters: [{ name: t('EasyShot 项目'), extensions: ['easyshot'] }] });
    if (result.canceled) return null;
    return validateProject(await readProject(result.filePaths[0]));
  });
  handle('easyshot:project-save', async value => {
    const project = validateProject(value);
    const result = await dialog.showSaveDialog(window, {
      title: t('保存可编辑项目（保留原图）'), defaultPath: join(app.getPath('pictures'), 'EasyShot.easyshot'),
      filters: [{ name: t('EasyShot 项目'), extensions: ['easyshot'] }],
    });
    if (result.canceled || !result.filePath) return null;
    const path = result.filePath.toLowerCase().endsWith('.easyshot') ? result.filePath : `${result.filePath}.easyshot`;
    await writeProject(path, project);
    return path;
  });
  handle('easyshot:desktop-status', () => desktopShell.getStatus());
  handle('easyshot:window-reveal', () => { desktopShell.showWindow(); });
  handle('easyshot:record-toolbar', async error => {
    // A take abandoned just as the app quits still finishes its cancel, and the recorder re-arms this bar as it
    // goes idle (RecorderPanel.tsx:92). A window created after quit has walked the window list is never closed,
    // so it would keep the process alive; a quitting app has nothing to re-arm for.
    if (quitting) return;
    if (error !== undefined && (typeof error !== 'string' || error.length > 20000)) throw new Error('无效的录制错误');
    if (capturing || recordingActive || recordingGrant || recordingDesktop || autoScroll || stoppingScroll) throw new Error('正在截图或录制，请先完成当前操作');
    await desktopTools.recordBar(error as string | undefined);
    window.hide();
  });
  handle('easyshot:capture-preferences', () => store.preferences());
  handle('easyshot:capture-preferences-preview', value => store.previewPreferences(value));
  handle('easyshot:capture-preferences-save', async (value, token) => {
    const result = await store.savePreferences(value, token);
    notifyHistory(result.warning);
    return result;
  });
  handle('easyshot:history-maintain', maintainHistory);
  handle('easyshot:history-status', async () => {
    const status = await store.status();
    return { ...status, warning: historyWarning ?? status.warning };
  });
  handle('easyshot:history-storage', () => store.storage());
  handle('easyshot:history-clear', async () => {
    const result = await store.clear();
    notifyHistory(result.warning);
    return result;
  });
  handle('easyshot:app-preferences', () => appPreferences.get());
  handle('easyshot:app-preferences-set', async value => {
    const preferences = await appPreferences.save(value);
    publishAppPreferences(preferences);
    return preferences;
  });
  handle('easyshot:diagnostics', () => diagnostics());
  handle('easyshot:diagnostics-save', async () => {
    const info = await diagnostics();
    let log = '';
    try {
      const text = await readFile(logFile, 'utf8');
      log = text.split('\n').slice(-200).join('\n');
    } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
    const result = await dialog.showSaveDialog(window, {
      title: t('保存诊断报告'),
      defaultPath: join(app.getPath('desktop'), `EasyShot-diagnostics-${new Date().toISOString().slice(0, 10)}.txt`),
      filters: [{ name: t('文本文件'), extensions: ['txt'] }],
    });
    if (result.canceled || !result.filePath) return null;
    const path = result.filePath.toLowerCase().endsWith('.txt') ? result.filePath : `${result.filePath}.txt`;
    await writeAtomic(path, `${JSON.stringify(info, null, 2)}\n\n--- main.log (最近 200 行) ---\n${log}`);
    return path;
  });
  handle('easyshot:logs-open', async () => {
    const directory = join(app.getPath('userData'), 'logs');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const failure = await shell.openPath(directory);
    if (failure) throw new Error(failure);
  });
  handle('easyshot:update-state', () => updates.current());
  handle('easyshot:update-check', () => updates.check());
  handle('easyshot:update-download', () => updates.download());
  handle('easyshot:update-install', async () => {
    if (updates.current().phase !== 'ready') return;
    // Squirrel.Mac only swaps the bundle once every window has closed, and the tray answers a close
    // by hiding the window, so the shutdown has to finish before the installer is told to quit.
    if (historyTimer) clearInterval(historyTimer);
    if (!quitting) { quitting = true; await stopNativeHelpers(); }
    desktopTools.dispose();
    updates.install();
  });
  handle('easyshot:update-preferences-set', value => updates.save(value));
  handle('easyshot:settings-export', async () => {
    const bundle = await currentSettingsBundle();
    const result = await dialog.showSaveDialog(window, {
      title: t('导出设置备份'),
      defaultPath: join(app.getPath('desktop'), `EasyShot-settings-${new Date().toISOString().slice(0, 10)}.json`),
      filters: [{ name: t('EasyShot 设置备份'), extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return null;
    const path = result.filePath.toLowerCase().endsWith('.json') ? result.filePath : `${result.filePath}.json`;
    await writeAtomic(path, JSON.stringify(bundle, null, 2));
    return path;
  });
  handle('easyshot:settings-import', async () => {
    const result = await dialog.showOpenDialog(window, { title: t('导入设置备份'), properties: ['openFile'], filters: [{ name: t('EasyShot 设置备份'), extensions: ['json'] }] });
    if (result.canceled) return null;
    const path = result.filePaths[0];
    if ((await stat(path)).size > 256 * 1024) throw new Error('设置备份超过 256 KiB，可能不是 EasyShot 设置文件');
    let value: unknown;
    try { value = JSON.parse(await readFile(path, 'utf8')); }
    catch { throw new Error('设置备份不是有效的 JSON 文件'); }
    const bundle = parseSettingsBundle(value);
    await applySettingsBundle(bundle);
    return { version: bundle.version };
  });
  handle('easyshot:settings-reset', async () => {
    await applySettingsBundle(defaultSettingsBundle());
  });
  handle('easyshot:quick-enabled', () => quickAccess.enabled);
  handle('easyshot:quick-preferences', () => quickAccess.preferences);
  handle('easyshot:quick-preferences-set', async value => {
    const preferences = await quickAccess.setPreferences(value);
    desktopTools.quickPreferencesChanged();
    return preferences;
  });
  handle('easyshot:quick-restore-count', () => desktopTools.quickRestoreCount);
  handle('easyshot:quick-restore', () => { checkQuickRestore(); return desktopTools.restoreQuickAccess(); });
  handle('easyshot:desktop-mask-status', () => ({ supported: supportsNativeDesktop(), enabled: maskDesktop }));
  handle('easyshot:desktop-mask-set', value => {
    if (typeof value !== 'boolean') throw new Error('无效的桌面遮蔽设置');
    if (value && !supportsNativeDesktop()) throw new Error('当前平台尚不支持隐藏桌面图标');
    if (capturing || recordingActive || autoScroll || stoppingScroll) throw new Error('请先完成当前截图或录制，再修改桌面遮蔽设置');
    maskDesktop = value;
  });
  handle('easyshot:quick-enabled-set', async value => {
    if (typeof value !== 'boolean') throw new Error('无效的快捷浮窗设置');
    await quickAccess.setEnabled(value);
    if (!value) desktopTools.closeQuickAccess('image');
  });
  handle('easyshot:quick-record-enabled', () => quickAccess.recordingEnabled);
  handle('easyshot:quick-record-enabled-set', async value => {
    if (typeof value !== 'boolean') throw new Error('无效的录屏快捷浮窗设置');
    await quickAccess.setRecordingEnabled(value);
    if (!value) desktopTools.closeQuickAccess('recording');
  });
  handle('easyshot:quick-record-send', async id => {
    checkRecordingQuickAccess(false);
    const clip = await recordingClip(stringId(id));
    await desktopTools.recordingQuickAccess(clip, await recordingPath(clip.id));
  });
  handle('easyshot:quick-send', async (value, name, captureId) => {
    if (typeof name !== 'string' || !name.trim() || name.length > 300 || typeof captureId !== 'string' || !/^[a-f0-9-]{36}$/.test(captureId)) throw new Error('无效的浮窗图片信息');
    await desktopTools.quickAccess(pngFromData(value), name, 'rendered', captureId);
  });
  handle('easyshot:inbox-preferences', () => inbox.current);
  handle('easyshot:inbox-system-status', () => inbox.systemStatus());
  handle('easyshot:inbox-preferences-set', value => inbox.setPreferences(value));
  handle('easyshot:inbox-folder', async () => {
    const result = await dialog.showOpenDialog(window, { title: t('选择监听文件夹'), properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  handle('easyshot:manual-start', async (value, region, size) => {
    if (autoScroll || stoppingScroll || capturing || recordingActive || recordingGrant) throw new Error('已有截图或录制任务正在进行');
    const id = stringId(value), match = /^window:(\d+):\d+$/.exec(id);
    if (!match || BrowserWindow.getAllWindows().some(w => w.getMediaSourceId() === id)) throw new Error('连续拼接请选择其他应用的窗口；屏幕和跨显示器请使用逐帧拼接');
    scrollSelection(region, size);
    // `scrollSelection` answers in fractions of the frame, which is what the scroll helper wants. The
    // frame stream is scoped in window pixels, so it gets the selection as the user drew it.
    const area = region as Rect;
    checkCapturePermission();
    let bounds: Rect | undefined;
    if (supportsNativeDesktop()) {
      const current = await scrollInput.bounds(match[1]);
      bounds = current;
      const preview = scrollPreview;
      if (!preview || preview.id !== id || (['x', 'y', 'width', 'height'] as const).some(key => preview.bounds[key] !== current[key])) throw new Error('窗口位置或尺寸已变化，请重新捕获首帧并选择内容区域');
    }
    if (autoScroll || stoppingScroll || capturing || recordingActive || recordingGrant) throw new Error('已有截图或录制任务正在进行');
    if (!size || typeof size !== 'object' || !('width' in size) || !('height' in size)
      || typeof size.width !== 'number' || typeof size.height !== 'number') throw new Error('来源尺寸无效');
    const session: AutoScrollSession = { id, width: size.width, height: size.height, steps: 0, deadline: Date.now() + autoScrollBudget,
      visible: window.isVisible(), restorePins: desktopTools.hidePins(), stopped: false, stepping: false, manual: true, bounds, selection: area };
    autoScroll = session;
    try {
      window.hide();
      // The seed stays a whole-window image: the renderer crops it by `region`, exactly as it always
      // has. Only the loop's frames are streamed pre-cropped to that same region.
      const whole = { x: 0, y: 0, width: session.width, height: session.height };
      const image = await beginScrollStream(session, whole) ?? (await autoFrame()).image;
      if (session.streamRegion) await recropScrollStream(session, area);
      await desktopTools.scrollMonitor(image.resize({ width: 200, height: 280, quality: 'good' }), 'manual', area);
      if (session.stopped || autoScroll !== session) throw new Error('连续采集启动已取消');
      return { frame: { dataUrl: image.toDataURL(), ...image.getSize() }, deadline: session.deadline };
    } catch (error) { if (autoScroll === session) await stopAutoScroll(); throw error; }
  });
  handle('easyshot:auto-start', async (value, region, size) => {
    if (!supportsNativeDesktop()) throw new Error('当前平台尚不支持原生自动滚动，请使用手动拼接');
    if (autoScroll || stoppingScroll || capturing || recordingActive || recordingGrant) throw new Error('已有截图或录制任务正在进行');
    const id = stringId(value), match = /^window:(\d+):\d+$/.exec(id);
    if (!match || BrowserWindow.getAllWindows().some(w => w.getMediaSourceId() === id)) throw new Error('自动滚动请选择其他应用的窗口，不支持屏幕或 EasyShot 自身');
    const normalized = scrollSelection(region, size);
    const area = region as Rect;
    checkCapturePermission();
    const bounds = await scrollInput.bounds(match[1]);
    const preview = scrollPreview;
    if (!preview || preview.id !== id || (['x','y','width','height'] as const).some(key => preview.bounds[key] !== bounds[key])) throw new Error('窗口位置或尺寸已变化，请重新捕获首帧并选择内容区域');
    if (autoScroll || stoppingScroll || capturing || recordingActive || recordingGrant) throw new Error('已有截图或录制任务正在进行');
    if (!size || typeof size !== 'object' || !('width' in size) || !('height' in size)
      || typeof size.width !== 'number' || typeof size.height !== 'number') throw new Error('来源尺寸无效');
    const session: AutoScrollSession = { id, width: size.width, height: size.height, steps: 0, deadline: Date.now() + autoScrollBudget,
      visible: window.isVisible(), restorePins: desktopTools.hidePins(), stopped: false, stepping: false, bounds, selection: area };
    autoScroll = session;
    try {
      window.hide();
      await scrollInput.start(match[1], normalized);
      if (session.stopped || autoScroll !== session) throw new Error('自动滚动启动已取消');
      // No seed image is needed here, so the stream can go straight to the stitched region.
      const image = await beginScrollStream(session, area) ?? (await autoFrame()).image;
      await desktopTools.scrollMonitor(image.resize({ width: 200, height: 280, quality: 'good' }), 'automatic', area);
      if (session.stopped) throw new Error('自动滚动启动已取消');
      // The renderer loops until the same instant the capture side refuses further frames; handing the
      // deadline over keeps the two limits in step without the renderer having to know the platform.
      return { deadline: session.deadline };
    } catch (error) { await stopAutoScroll(); throw error; }
  });
  handle('easyshot:scroll-target', async (): Promise<ScrollTargetStart | null> => {
    if (!supportsNativeDesktop()) throw new Error('当前平台尚不支持直接选择滚动窗口，请使用手动拼接');
    if (capturing || recordingActive || recordingGrant || recordingDesktop || autoScroll || stoppingScroll) throw new Error('已有截图或录制任务正在进行');
    checkCapturePermission();
    const wasVisible = window.isVisible();
    const restorePins = desktopTools.hidePins();
    let pinOwner = false;
    capturing = true;
    try {
      window.hide();
      await new Promise(resolve => setTimeout(resolve, 220));
      const displays = screen.getAllDisplays();
      if (!displays.length || displays.length > 16) throw new Error('无法读取有效显示器（最多支持 16 个）');
      // The picker only needs window ids, names and bounds; asking Chromium for thumbnails makes it
      // render every window on the desktop first, which is where the multi-second pause before the
      // picker came from. The floating window list is a separate helper, so it runs alongside.
      const windowsTask = scrollInput.windows();
      const screensTask = captureScreenFrames(displays, 'scroll-target');
      const windowSourcesTask = desktopSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
      // The desktop mask allows one capture at a time, so masking keeps the two requests in order.
      const [screens, windowSources, nativeWindows] = await (maskDesktop
        ? (async () => [await screensTask, await windowSourcesTask, await windowsTask] as const)()
        : Promise.all([screensTask, windowSourcesTask, windowsTask]));
      const own = new Set(BrowserWindow.getAllWindows().map(value => value.getMediaSourceId()).filter(Boolean));
      const windows = nativeWindows.flatMap(target => {
        const source = windowSources.find(source => source.id.split(':')[1] === target.id);
        return source && !own.has(source.id) ? [{ ...target, name: source.name }] : [];
      });
      if (!windows.length) throw new Error('没有可滚动截图的窗口，请先打开目标窗口后重试');
      const picked = await desktopTools.select(screens, 'free', windows, false, 'window', {
        immediateWindowPick: true,
        promptTitle: t('选择滚动截图窗口'),
        promptHint: t('点击目标窗口立即整窗框选，也可以直接拖动框选窗口内要滚动的内容；Esc 取消'),
      });
      if (!picked?.windowId) return null;
      const nativeWindowId = picked.windowId;
      const source = windowSources.find(source => source.id.split(':')[1] === nativeWindowId);
      if (!source) throw new Error('目标窗口已关闭，请重新选择');
      await scrollInput.focus(nativeWindowId);
      // The helper now returns as soon as the window really is in front, so this only covers the last
      // animation frame rather than standing in for a blind wait after the request.
      await new Promise(resolve => setTimeout(resolve, 100));
      const bounds = await scrollInput.bounds(nativeWindowId);
      const display = screen.getDisplayMatching({ x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) });
      // A plain click on the picker answers with the exact window rect; anything smaller came from a
      // drag that already frames the content, so that drag is used as-is and the second overlay never
      // opens. The window must still sit where the picker saw it, or its pixels would not line up.
      const placed = localWindowTargets(windows, picked.display.bounds).find(target => target.id === nativeWindowId)?.rect;
      const dragged = placed && !sameRect(placed, picked.rect)
        && Math.abs(placed.x - (bounds.x - picked.display.bounds.x)) <= 1 && Math.abs(placed.y - (bounds.y - picked.display.bounds.y)) <= 1
        && Math.abs(placed.width - bounds.width) <= 1 && Math.abs(placed.height - bounds.height) <= 1
        ? { x: picked.rect.x - placed.x, y: picked.rect.y - placed.y, width: picked.rect.width, height: picked.rect.height } : undefined;
      if (process.platform === 'win32') {
        // The second overlay shows only the selected window. Its native image
        // extent can include DWM borders that do not equal bounds * DPI.
        let preview: Awaited<ReturnType<WindowFrames['frame']>>;
        try { preview = await windowFrames.frame(source.id, undefined, bounds); }
        finally { await windowFrames.stop(); }
        const image = validateImage(nativeImage.createFromBuffer(preview.png));
        const size = image.getSize();
        const viewport = { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) };
        let region: Rect;
        if (dragged) region = regionPixels(windowLocalRect(dragged, viewport), viewport, size);
        else {
          const selected = await desktopTools.select([{ display, image, bounds: viewport }], 'free', [], false, undefined, {
            promptTitle: t('框选滚动区域'),
            promptHint: t('在目标窗口上拖动选择要滚动的内容，松开即开始采集；Esc 取消'),
          });
          if (!selected) return null;
          region = regionPixels(selected.rect, viewport, size);
        }
        scrollSelection(region, size);
        const current = await scrollInput.bounds(nativeWindowId);
        if ((['x', 'y', 'width', 'height'] as const).some(key => current[key] !== bounds[key])) throw new Error('窗口位置或尺寸发生变化，请重新选择');
        scrollPreview = { id: source.id, bounds };
        const session: AutoScrollSession = { id: source.id, width: size.width, height: size.height, steps: 0, deadline: Date.now() + autoScrollBudget,
          visible: true, restorePins, stopped: false, stepping: false, manual: true, bounds, selection: region };
        autoScroll = session; pinOwner = true;
        try {
          const { image: first } = await autoFrame();
          await desktopTools.scrollMonitor(first.resize({ width: 200, height: 280, quality: 'good' }), 'manual', region);
          if (session.stopped || autoScroll !== session) throw new Error('连续采集启动已取消');
          return { source: { id: source.id, name: source.name, kind: 'window', thumbnail: first.resize({ width: 300 }).toDataURL() },
            region, frame: { dataUrl: first.toDataURL(), ...first.getSize() }, deadline: session.deadline };
        } catch (error) { if (autoScroll === session) await stopAutoScroll(); throw error; }
      }
      const size = { width: Math.round(bounds.width * display.scaleFactor), height: Math.round(bounds.height * display.scaleFactor) };
      const viewport = { x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) };
      scrollPreview = { id: source.id, bounds };
      const session: AutoScrollSession = { id: source.id, width: size.width, height: size.height, steps: 0, deadline: Date.now() + autoScrollBudget,
        visible: true, restorePins, stopped: false, stepping: false, manual: true, bounds };
      autoScroll = session;
      try {
        // One window frame feeds both the region overlay and the first stitched frame: the pixels the
        // user draws on are exactly the pixels that get stitched, the desktop is not captured a second
        // time just to draw an overlay over it, and no other window can end up inside the selection.
        // It comes from the stream that will keep running, so the overlay opens immediately instead of
        // after a fresh window capture.
        const whole = { x: 0, y: 0, width: session.width, height: session.height };
        const image = await beginScrollStream(session, whole) ?? (await autoFrame()).image;
        let region: Rect;
        if (dragged) region = regionPixels(windowLocalRect(dragged, viewport), viewport, image.getSize());
        else {
          const selected = await desktopTools.select([{ display, image, bounds: viewport }], 'free', [], false, undefined, {
            promptTitle: t('框选滚动区域'),
            promptHint: t('在目标窗口上拖动选择要滚动的内容，松开即开始采集；Esc 取消'),
          });
          // The selection was cancelled, so nothing may stay hidden on its behalf: the session exists
          // only to hold the frame that was just captured.
          if (!selected) { await stopAutoScroll(); return null; }
          region = regionPixels(selected.rect, viewport, image.getSize());
        }
        scrollSelection({ x: 0, y: 0, ...size }, size);
        if (region.x < 0 || region.y < 0 || region.x + region.width > size.width || region.y + region.height > size.height) throw new Error('滚动区域必须位于所选窗口内，请重新选择窗口或缩小区域');
        scrollSelection(region, size);
        // Now that the stitched region is known, the stream narrows to it: every later frame arrives
        // cropped, which is a few megabytes instead of the whole window.
        if (session.streamRegion) await recropScrollStream(session, region);
        pinOwner = true;
        await desktopTools.scrollMonitor(image.resize({ width: 200, height: 280, quality: 'good' }), 'manual', region);
        if (session.stopped || autoScroll !== session) throw new Error('连续采集启动已取消');
        return {
          source: { id: source.id, name: source.name, kind: 'window', thumbnail: image.resize({ width: 300 }).toDataURL() },
          region, frame: { dataUrl: image.toDataURL(), ...image.getSize() }, deadline: session.deadline,
        };
      } catch (error) { if (autoScroll === session) await stopAutoScroll(); throw error; }
    } finally {
      capturing = false;
      if (!pinOwner) {
        restorePins();
        if (wasVisible && !window.isDestroyed() && !quitting) { window.show(); window.focus(); }
      }
    }
  });
  handle('easyshot:auto-step', async () => {
    const session = autoScroll;
    if (!session || session.stopped) throw new CancelledError('自动滚动任务已停止');
    if (session.manual) throw new Error('手动连续采集不发送滚轮事件，请在目标窗口自行向下滚动');
    if (session.stepping) throw new Error('自动滚动请求正在进行');
    if (session.steps >= 200 || Date.now() >= session.deadline) throw new Error(`自动滚动已达到 200 次或 ${Math.round(autoScrollBudget / 60_000)} 分钟上限`);
    session.stepping = true; session.steps++;
    // settle window: a short step needs a real pause before the next frame, or a page that
    // is still easing into place is captured mid-animation and cannot be aligned.
    try { await scrollInput.step(); await new Promise(resolve => setTimeout(resolve, 300)); }
    finally { session.stepping = false; }
  });
  handle('easyshot:auto-frame', async () => {
    if (autoScroll?.streamRegion) {
      const { pixels, width, height } = await streamFrame();
      // The exact bytes, not a view onto a pooled buffer: the renderer owns this copy.
      return { pixels: pixels.buffer.slice(pixels.byteOffset, pixels.byteOffset + pixels.byteLength), width, height };
    }
    const { image, png } = await autoFrame();
    return { dataUrl: png ? `data:image/png;base64,${png.toString('base64')}` : image.toDataURL(), ...image.getSize() };
  });
  handle('easyshot:scroll-trace', value => {
    const session = autoScroll;
    if (!session) return;
    const fields = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    const trace: Record<string, string | number> = { frame: session.frames ?? 0 };
    for (const key of ['offset', 'added', 'width', 'height', 'misses', 'expected'] as const) {
      const item = fields[key];
      if (typeof item === 'number' && Number.isFinite(item)) trace[key] = Math.round(item);
    }
    if (typeof fields.error === 'string' && fields.error) trace.error = fields.error.slice(0, 160);
    if (typeof fields.note === 'string' && fields.note) trace.note = fields.note.slice(0, 120);
    const stats = fields.stats;
    if (stats && typeof stats === 'object') for (const [key, item] of Object.entries(stats as Record<string, unknown>)) {
      if (typeof item === 'number' && Number.isFinite(item)) trace[key] = Math.round(item);
    }
    const band = fields.band;
    if (band && typeof band === 'object') {
      const { start, end } = band as { start?: unknown; end?: unknown };
      if (typeof start === 'number' && typeof end === 'number') trace.band = `${Math.round(start)}-${Math.round(end)}`;
    }
    if (typeof fields.error === 'string' && fields.error) void dumpScrollFrame(session, fields.error);
    // A session produces eight of these a second while it runs. The first thirty describe how it
    // started; after that only failures and notes are worth the lines.
    const lines = (session.traceLines = (session.traceLines ?? 0) + 1);
    if (lines > 30 && lines % 10 && trace.error === undefined && trace.note === undefined) return;
    logDiagnostic('[EasyShot:match]', JSON.stringify(trace));
  });
  handle('easyshot:auto-stop', () => stopAutoScroll());
  handle('easyshot:scroll-reveal', () => {
    if (window.isDestroyed() || quitting) return;
    if (window.isMinimized()) window.restore();
    window.show(); window.focus();
  });
  handle('easyshot:auto-progress', value => {
    if (!autoScroll || autoScroll.stopped) throw new CancelledError('自动滚动任务已停止');
    if (!value || typeof value !== 'object' || !('dataUrl' in value) || !('width' in value) || !('height' in value) || !('frames' in value)
      // A valid 240×300 high-entropy RGBA PNG can exceed 200k base64 chars.
      // Keep dimensions strict below, with room for worst-case PNG overhead.
      || typeof value.dataUrl !== 'string' || value.dataUrl.length > 512 * 1024 || typeof value.frames !== 'number'
      || !Number.isInteger(value.frames) || value.frames < 1 || value.frames > 201
      || typeof value.width !== 'number' || typeof value.height !== 'number'
      || ('status' in value && (typeof value.status !== 'string' || value.status.length > 300))
      || ('axis' in value && value.axis !== 'vertical' && value.axis !== 'horizontal')) throw new Error('无效的长图预览');
    scrollSelection({ x: 0, y: 0, width: value.width, height: value.height }, value);
    const image = pngFromData(value.dataUrl), preview = image.getSize();
    if (preview.width > 240 || preview.height > 300) throw new Error('长图预览尺寸超出上限');
    const progress: ScrollProgress = { dataUrl: value.dataUrl, width: value.width, height: value.height, frames: value.frames };
    if ('status' in value && typeof value.status === 'string') progress.status = value.status;
    if ('axis' in value && (value.axis === 'vertical' || value.axis === 'horizontal')) progress.axis = value.axis;
    desktopTools.updateScrollMonitor(progress);
  });
  handle('easyshot:pin', value => desktopTools.pin(pngFromData(value)));
  handle('easyshot:region-start', async (recognition, options, kind) => {
    if (recognition !== undefined && recognition !== true) throw new Error('无效的框选识别参数');
    if (recognition !== true) return captureRegion(options, false);
    if (kind !== 'ocr' && kind !== 'qr') throw new Error('无效的识别类型');
    const frame = await captureRegion(options, true);
    if (frame) openRecognitionViewer(kind, frame.dataUrl, recognitionAnchor());
    return null;
  });
  handle('easyshot:region-repeat', options => captureRegion(options, false, true));
  handle('easyshot:region-available', () => Boolean(lastRegion));
  handle('easyshot:screen-permission-settings', () => openScreenPermissionSettings(process.platform, url => shell.openExternal(url)), event => desktopTools.isRecordBarSender(event));
  // The record bar renders the same PermissionHelp as the main window, so a refused take there has to be able to
  // send the user to the right privacy pane; without this the bar answers "request from unknown page rejected" instead.
  handle('easyshot:input-permission-settings', () => openInputPermissionSettings(process.platform, url => shell.openExternal(url)), event => desktopTools.isRecordBarSender(event));
  handle('easyshot:accessibility-permission-settings', () => openAccessibilityPermissionSettings(process.platform, url => shell.openExternal(url)), event => desktopTools.isRecordBarSender(event));
  handle('easyshot:media-permission-settings', permission => openMediaPermissionSettings(process.platform, permission, url => shell.openExternal(url)), event => desktopTools.isRecordBarSender(event));
  handle('easyshot:permission-status', () => inspectPermissions({
    platform: process.platform,
    mediaAccess: media => systemPreferences.getMediaAccessStatus(media),
    accessibilityTrusted: () => systemPreferences.isTrustedAccessibilityClient(false),
    // Input monitoring has no Electron API; the helper answers the same preflight the recorder uses.
    inputMonitoring: async () => {
      try {
        const { stdout } = await exec(helperPath('input'), ['--check'], { timeout: 5000, windowsHide: true });
        const value: unknown = JSON.parse(stdout);
        return value && typeof value === 'object' && 'allowed' in value && typeof value.allowed === 'boolean' ? value.allowed : null;
      } catch { return null; }
    },
    storageWritable: async () => {
      try { await access(app.getPath('userData'), constants.W_OK); return true; } catch { return false; }
    },
  }));
  handle('easyshot:storage-open', async () => {
    const failure = await shell.openPath(app.getPath('userData'));
    if (failure) throw new Error(failure);
  });
  handle('easyshot:sources', listCaptureSources);
  handle('easyshot:capture', async (value, options) => {
    const source = await captureSource(value, undefined, options);
    return source ? retain(source.image, source.name, true, source.displayId, source.flightFrom) : null;
  });
  handle('easyshot:capture-fullscreen', async options => {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const source = await captureSource(`screen:${display.id}`, undefined, options);
    return source ? retain(source.image, source.name, true, source.displayId, source.flightFrom) : null;
  });
  handle('easyshot:capture-active-window', async options => {
    if (!supportsNativeDesktop()) throw new Error('当前平台暂不支持截取当前窗口，请使用「选择来源…」');
    const target = await scrollInput.activeWindow();
    const display = screen.getDisplayMatching({ x: Math.round(target.bounds.x), y: Math.round(target.bounds.y), width: Math.round(target.bounds.width), height: Math.round(target.bounds.height) });
    const nativeSize = { width: Math.round(target.bounds.width * display.scaleFactor), height: Math.round(target.bounds.height * display.scaleFactor) };
    const source = await captureSource(`window:${target.id}`, nativeSize, options);
    return source ? retain(source.image, source.name, true, source.displayId, source.flightFrom) : null;
  });
  handle('easyshot:frame', async (value, scrolling) => {
    if (scrolling !== undefined && typeof scrolling !== 'boolean') throw new Error('无效的滚动预览选项');
    const id = stringId(value), match = /^window:(\d+):\d+$/.exec(id);
    if (scrolling === true && match && process.platform === 'win32') {
      const captured = await withCapture(parseCaptureOptions(undefined), async () => {
        try {
          const frame = await windowFrames.frame(id);
          scrollPreview = { id, bounds: frame.target.bounds };
          const image = validateImage(nativeImage.createFromBuffer(frame.png));
          return { dataUrl: image.toDataURL(), ...image.getSize() };
        } finally { await windowFrames.stop(); }
      });
      if (!captured) throw new Error('截取帧已取消');
      return captured;
    }
    if (id === compositeDesktopId) {
      if (scrolling !== true) throw new Error('跨显示器来源只用于手动滚动拼接');
      const frame = await withCapture(parseCaptureOptions(undefined), async () => {
        const layout = desktopCompositeLayout(screen.getAllDisplays());
        const frames = await captureScreenFrames(screen.getAllDisplays(), 'composite');
        if (desktopCompositeLayout(screen.getAllDisplays()).signature !== layout.signature) throw new Error('显示器配置已变化，请重新开始拼接');
        let sourcePixels = 0;
        const images = layout.displays.map(d => {
          const frame = frames.find(candidate => candidate.display.id === d.id);
          if (!frame) throw new Error('无法匹配屏幕截图与显示器，请检查桌面会话或权限');
          const image = frame.image, size = image.getSize();
          sourcePixels += size.width * size.height;
          return { id: d.id, image, ...size };
        });
        if (sourcePixels > 80_000_000) throw new Error('跨显示器来源超过 8000 万像素');
        const data = composeDesktopBitmaps(layout, images.map(({ id, image, width, height }) => ({ id, width, height, data: image.toBitmap() })));
        const image = nativeImage.createFromBitmap(Buffer.from(data), { width: layout.bounds.width, height: layout.bounds.height });
        const png = image.toPNG();
        if (png.length > maxBytes) throw new Error('跨显示器图片超过 50 MB，请调整分辨率');
        return { dataUrl: `data:image/png;base64,${png.toString('base64')}`, ...image.getSize(), displayConfiguration: layout.signature };
      });
      if (!frame) throw new Error('跨显示器截取帧已取消');
      return frame;
    }
    let nativeSize: { width: number; height: number } | undefined, bounds: Rect | undefined;
    if (scrolling && match && supportsNativeDesktop()) {
      checkCapturePermission();
      bounds = await scrollInput.bounds(match[1]);
      const display = screen.getDisplayMatching({ x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) });
      nativeSize = { width: Math.round(bounds.width * display.scaleFactor), height: Math.round(bounds.height * display.scaleFactor) };
      scrollSelection({ x: 0, y: 0, ...nativeSize }, nativeSize);
    }
    const source = await captureSource(id, nativeSize, parseCaptureOptions(undefined));
    if (!source) throw new Error('截取帧已取消');
    const { image } = source;
    if (scrolling && bounds) scrollPreview = { id, bounds };
    return { dataUrl: image.toDataURL(), ...image.getSize() };
  });
  handle('easyshot:retain', async (value, name, scrollCapture) => {
    if (typeof name !== 'string' || !name.trim() || name.length > 100) throw new Error('无效的图片名称');
    if (scrollCapture !== undefined && typeof scrollCapture !== 'boolean') throw new Error('无效的长图标识');
    return retain(pngFromData(value), name, scrollCapture === true, scrollCapture === true ? lastCaptureDisplayId : undefined);
  });
  handle('easyshot:whiteboard', () => retainWhiteboard());
  handle('easyshot:web', async value => retain(await webCapture.capture(value), '网页长截图', true));
  handle('easyshot:web-cancel', () => webCapture.cancel());
  viewerHandle('easyshot:recognition-preferences', () => recognitionPreferences.get());
  handle('easyshot:recognition-preferences-save', value => recognitionPreferences.save(value));
  handle('easyshot:shortcuts', () => shortcutPreferences.get());
  handle('easyshot:shortcuts-save', value => shortcutPreferences.save(value, next => desktopShell.prepareShortcuts(next)));
  handle('easyshot:recording-preferences', () => recordingPreferences.get());
  handle('easyshot:recording-preferences-save', value => recordingPreferences.save(value));
  viewerHandle('easyshot:ocr', async (event, value, languages, layout) => {
    if (layout !== undefined && typeof layout !== 'boolean') throw new Error('文字识别布局选项无效');
    const image = pngFromData(value);
    const size = image.getSize();
    if (size.width * size.height > 20_000_000) throw new Error('文字识别最多支持 2000 万像素，请先裁剪或缩小图片');
    const selected = languages === undefined ? (await recognitionPreferences.get()).languages : parseOcrLanguages(languages);
    // Hand the renderer's PNG straight to the helper: decoding it above already proved the pixels,
    // and re-encoding it here cost another 0.1–0.3 s on a Retina capture for no validation gain.
    const dataUrl = value as string;
    const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
    const started = Date.now();
    const result = await ocr.recognize(bytes, helperPath('ocr'),
      progress => { if (!event.sender.isDestroyed()) event.sender.send('easyshot:ocr-progress', progress); }, selected, layout === true);
    // One line per recognition: a later "OCR got slow again" report can be checked against this
    // instead of guessing whether it was the model, the image, or the machine.
    logDiagnostic('[EasyShot:ocr]', JSON.stringify({ ms: Date.now() - started, bytes: bytes.length, pixels: `${size.width}x${size.height}`, languages: selected, layout: layout === true }));
    return result;
  });
  viewerHandle('easyshot:ocr-cancel', () => ocr.cancel());
  handle('easyshot:recognition-viewer-open', (kind, value) => {
    if (kind !== 'ocr' && kind !== 'qr') throw new Error('无效的识别类型');
    if (typeof value !== 'string' || !value.startsWith('data:image/') || value.length > maxBytes * 2) throw new Error('无效的识别图片');
    openRecognitionViewer(kind, value, recognitionAnchor());
  });
  ipcMain.handle('easyshot:recognition-viewer-data', (event, uuid) => {
    const ownViewer = [...recognitionWindows].find(viewer => !viewer.isDestroyed() && viewer.webContents === event.sender);
    if (!ownViewer || typeof uuid !== 'string') return { ok: false, error: '权限不足' };
    const anchor = recognitionAnchors.get(ownViewer);
    const data = recognitionJobs.get(uuid);
    if (data) recognitionJobs.delete(uuid);
    return { ok: true, value: data ? { ...data, pinnable: Boolean(anchor && !anchor.isDestroyed()) } : null };
  });
  viewerHandle('easyshot:recognition-viewer-pin', (event, pinned) => {
    const viewer = [...recognitionWindows].find(w => !w.isDestroyed() && w.webContents === event.sender);
    if (!viewer || typeof pinned !== 'boolean') throw new Error('权限不足');
    const anchor = recognitionAnchors.get(viewer);
    if (!anchor || anchor.isDestroyed()) {
      viewer.setParentWindow(null);
      return false;
    }
    viewer.setParentWindow(pinned ? anchor : null);
    return pinned;
  });
  ipcMain.handle('easyshot:viewer-copy', (event, text) => {
    const isOwnViewer = BrowserWindow.getAllWindows().some(w => w !== window && w.webContents === event.sender);
    if (!isOwnViewer || typeof text !== 'string' || text.length > 1_000_000) return { ok: false, error: '权限不足' };
    try { clipboard.writeText(text); return { ok: true, value: undefined }; }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : '复制失败，请手动复制' }; }
  });
  handle('easyshot:text-copy', async value => {
    if (typeof value !== 'string' || value.length > 1_000_000) throw new Error('文字格式无效或内容过长');
    await clipboard.writeText(value);
  });
  handle('easyshot:audio-capabilities', () => recordingCapabilities());
  handle('easyshot:input-start', async value => {
    if (!supportsNativeDesktop()) throw new Error('当前平台尚不支持跨应用输入强调');
    const id = stringId(value);
    if (id !== activeSourceId || !recordingActive) throw new Error('仅允许在已授权的录制任务中开启输入监控');
    const sources = await desktopCapturer.getSources({ types: ['screen','window'], thumbnailSize: { width:0,height:0 } });
    const source = sources.find(source=>source.id===id);
    if (!source) throw new Error('录制来源已经关闭');
    const kind = id.startsWith('screen:') ? 'screen' : 'window';
    const nativeId = kind === 'screen' ? await nativeDisplayId(source.display_id) : id.split(':')[1];
    if (!/^\d+$/.test(nativeId)) throw new Error('无法取得录制来源的原生坐标标识');
    await inputCapture.start(kind,nativeId,event=>{
      if (!window.isDestroyed()) window.webContents.send('easyshot:record-input',event);
    });
  });
  handle('easyshot:input-stop', () => inputCapture.stop());
  handle('easyshot:record-screen-start', async (sourceId, fps, cursorFree) => {
    if (cursorFree !== undefined && typeof cursorFree !== 'boolean') throw new Error('无效的独立光标采集参数');
    if (!supportsNativeDesktop()) throw new Error('当前平台尚不支持安全屏幕预览');
    if (typeof sourceId !== 'string' || !sourceId.startsWith('screen:') || sourceId !== activeSourceId
      || (!recordingActive && !recordingGrant) || recordingScreenSource) throw new Error('请先准备当前屏幕录制来源');
    const video = parseRecordingVideo({ fps });
    const source = (await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })).find(source => source.id === sourceId);
    if (!source || !screen.getAllDisplays().some(display => String(display.id) === source.display_id)) throw new Error('录制显示器已断开');
    recordingScreenSource = sourceId;
    recordedDisplays = displaysKey();
    try {
      await recordingScreen.start(await nativeDisplayId(source.display_id), video.fps, bytes => {
        if (!window.isDestroyed()) window.webContents.send('easyshot:record-screen-frame', bytes);
      }, error => {
        recordingScreenCursorFree = false;
        console.error('[EasyShot:record-screen]', error);
        if (!window.isDestroyed()) window.webContents.send('easyshot:record-input', { type: 'fault', error: error.message });
      }, cursorFree === true);
      recordingScreenCursorFree = cursorFree === true;
    } catch (error) { recordingScreenSource = undefined; throw error; }
  });
  handle('easyshot:record-screen-next', () => {
    if (!recordingScreenSource) throw new Error('屏幕预览已结束');
    recordingScreen.next();
  });
  handle('easyshot:record-camera-show', async (corner, ratio) => {
    if (!recordingDesktop || !recordingCapture || (corner !== 'left' && corner !== 'right')
      || typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < 0.2 || ratio > 5) throw new Error('无效的人像监看参数');
    if (activeSourceId?.startsWith('screen:') && recordingScreenSource !== activeSourceId) throw new Error('请先开启安全预览，避免人像重复入画');
    const capture = recordingCapture, work = screen.getDisplayMatching(capture).workArea;
    const size = Math.round(Math.min(Math.max(96, capture.width * 0.15), 200, capture.height * 0.34));
    const margin = Math.max(12, Math.round(capture.width * 0.02));
    const x = corner === 'left' ? capture.x + margin : capture.x + capture.width - size - margin;
    const y = capture.y + capture.height - size - margin;
    await desktopTools.recordingCamera({
      x: Math.round(Math.max(work.x, Math.min(x, work.x + work.width - size))),
      y: Math.round(Math.max(work.y, Math.min(y, work.y + work.height - size))),
      width: size, height: size,
    });
  });
  handle('easyshot:record-camera-update', bytes => {
    if (!recordingDesktop || !cameraAllowed || !(bytes instanceof Uint8Array) || bytes.length < 4 || bytes.length > 200_000
      || bytes[0] !== 255 || bytes[1] !== 216 || bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217) throw new Error('无效的人像监看帧');
    desktopTools.updateRecordingCamera(bytes);
  });
  async function selectRecordingTarget(mode: unknown, toolbar = false): Promise<RecordingTarget | null> {
    if (mode !== 'screen' && mode !== 'window' && mode !== 'region') throw new Error('无效的录制目标类型');
    if (mode === 'window' && !supportsNativeDesktop()) throw new Error('当前平台暂不支持选择单个录制窗口，请改用“录制整个屏幕”');
    return withCapture(parseCaptureOptions(undefined), async () => {
      const displays = screen.getAllDisplays();
      if (!displays.length || displays.length > 16) throw new Error('无法读取有效显示器（最多支持 16 个）');
      const frames = await captureScreenFrames(displays, 'record-target');
      const windowSources = mode === 'window' ? await desktopSources({ types: ['window'], thumbnailSize: { width: 300, height: 180 } }) : [];
      const windows = mode === 'window' ? (await scrollInput.windows()).flatMap(target => {
        const source = windowSources.find(source => source.id.split(':')[1] === target.id);
        return source ? [{ ...target, name: source.name }] : [];
      }) : [];
      if (mode === 'window' && !windows.length) throw new Error('没有可选择的录制窗口，请打开目标窗口后重新点击“录制窗口”');
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const frame = frames.find(candidate => candidate.display.id === display.id) ?? frames[0];
      const selected = toolbar && mode === 'screen'
        ? { display: frame.display, rect: { x: 0, y: 0, width: frame.display.bounds.width, height: frame.display.bounds.height }, aspect: 'free' as const, windowId: undefined }
        : await desktopTools.select(frames, 'free', windows, true, mode, toolbar ? { recordingToolbar: true, immediateWindowPick: true } : undefined);
      if (!selected) return null;
      const picked = mode === 'window' ? undefined : frames.find(item => item.display.id === selected.display.id);
      const source = mode === 'window'
        ? windowSources.find(source => source.id.split(':')[1] === selected.windowId)
        : picked?.source;
      if (!source) throw new Error('录制目标已关闭，请重新选择');
      const thumbnail = picked ? picked.image : source.thumbnail;
      const target: RecordingTarget = { source: { id: source.id, name: source.name, kind: mode === 'window' ? 'window' : 'screen', thumbnail: thumbnail.resize({ width: 300 }).toDataURL() } };
      if (mode === 'region') {
        const size = thumbnail.getSize(), bounds = selected.display.bounds;
        const crop = captureRegionPixels(selected.rect, bounds, size, selected.aspect);
        target.region = parseRecordingRegion({
          sourceId: source.id, displayId: selected.display.id, bounds, scaleFactor: selected.display.scaleFactor,
          rect: { x: crop.x / size.width * bounds.width, y: crop.y / size.height * bounds.height, width: crop.width / size.width * bounds.width, height: crop.height / size.height * bounds.height },
        }, source.id);
      }
      return target;
    }, () => !toolbar);
  }
  handle('easyshot:record-target', mode => selectRecordingTarget(mode));
  selectRecordBarTarget = mode => selectRecordingTarget(mode, true);
  // The window picker lists native windows intersected with capturable sources: the same set the on-screen
  // picker accepts, so a card here can never promise a window the recorder would refuse. Native order is
  // front-to-back, which makes the frontmost window the first card without extra sorting.
  async function listRecordWindows(): Promise<RecordWindow[]> {
    if (!supportsNativeDesktop()) throw new Error('当前平台暂不支持选择单个录制窗口，请改用“录制整个屏幕”');
    checkCapturePermission();
    const sources = await desktopSources({ types: ['window'], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: true });
    const windows = await scrollInput.windows();
    return windows.flatMap(target => {
      const source = sources.find(candidate => candidate.id.split(':')[1] === target.id);
      if (!source) return [];
      const appIcon = sourceIconDataUrl(source.appIcon);
      return [{
        id: source.id,
        name: source.name || target.name,
        thumbnail: source.thumbnail.toDataURL(),
        width: Math.round(target.bounds.width),
        height: Math.round(target.bounds.height),
        ...(appIcon ? { appIcon } : {}),
      }];
    });
  }
  async function pickRecordWindow(id: unknown): Promise<RecordingTarget> {
    if (typeof id !== 'string' || !/^window:\d+(?::\d+)?$/.test(id)) throw new Error('无效的录制窗口');
    if (!supportsNativeDesktop()) throw new Error('当前平台暂不支持选择单个录制窗口，请改用“录制整个屏幕”');
    checkCapturePermission();
    const sources = await desktopSources({ types: ['window'], thumbnailSize: { width: 320, height: 200 } });
    const source = sources.find(candidate => candidate.id === id);
    if (!source) throw new Error('所选窗口已关闭，请刷新窗口列表后重新选择');
    return { source: { id: source.id, name: source.name, kind: 'window', thumbnail: source.thumbnail.toDataURL() } };
  }
  recordBarWindows = listRecordWindows;
  selectRecordBarWindow = id => pickRecordWindow(id);
  handle('easyshot:record-desktop-start', async (value, annotations, dimOutsideSelection) => {
    const preferences = await recordingPreferences.get();
    const id = stringId(value);
    if ((annotations !== undefined && typeof annotations !== 'boolean') || (dimOutsideSelection !== undefined && typeof dimOutsideSelection !== 'boolean')) throw new Error('无效的录制辅助选项');
    if (recordingDesktop || id !== activeSourceId || (!recordingGrant && !recordingActive)) throw new Error('请先准备当前录制来源');
    const displays = screen.getAllDisplays();
    recordedDisplays = displaysKey();
    let capture: Rect | undefined, label = '仅摄像头';
    let display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    if (id !== 'camera:only') {
      const sources = await desktopCapturer.getSources({ types: [id.startsWith('screen:') ? 'screen' : 'window'], thumbnailSize: { width: 0, height: 0 } });
      const source = sources.find(source => source.id === id);
      if (!source) throw new Error('录制来源已关闭，请重新选择');
      label = source.name;
      if (id.startsWith('screen:')) {
        const target = displays.find(display => String(display.id) === source.display_id);
        if (!target) throw new Error('录制显示器已断开，请重新选择');
        display = target; capture = { ...target.bounds };
        if (activeRecordingRegion) {
          checkRecordingDisplay(activeRecordingRegion, displays);
          const rect = activeRecordingRegion.rect;
          capture = { x: target.bounds.x + rect.x, y: target.bounds.y + rect.y, width: rect.width, height: rect.height };
        }
      } else {
        capture = supportsNativeDesktop() ? await scrollInput.bounds(id.split(':')[1]) : { ...display.bounds };
        display = screen.getDisplayMatching(capture);
      }
    }
    recordingDesktop = true;
    recordingAnnotationsEnabled = capture !== undefined;
    recordingAnnotating = false;
    desktopTools.closeRecordBar(true);
    desktopTools.setQuickAccessRecording(true);
    try {
      desktopShell.beginRecordingControls(recordingControl);
      if (!desktopShell.hasRecordingStop()) throw new Error('无法建立菜单栏或全局停止入口，录制未启动');
      window.hide();
      if (id.startsWith('window:') && supportsNativeDesktop()) await scrollInput.focus(id.split(':')[1]);
      if (!await desktopTools.wait(preferences.countdownSeconds, display, true, label)) { endRecordingDesktop(); return false; }
      recordingCapture = capture;
      const workAreas = [display, ...displays.filter(candidate => candidate.id !== display.id)].map(candidate => candidate.workArea);
      // An unused full-screen transparent window can occlude the source app on
      // Windows and suppress its frame updates. Prepare drawing on demand,
      // while keeping the drawing control available from the start.
      if (recordingAnnotationsEnabled && capture && (process.platform !== 'win32' || annotations === true)) {
        await desktopTools.ensureRecordingAnnotation(capture);
      }
      if (dimOutsideSelection === true && activeRecordingRegion && capture) await desktopTools.recordingDim(displays.map(candidate => candidate.bounds), capture);
      await desktopTools.recordingMonitor(label, recordingControlBounds(workAreas, capture));
      if (annotations === true && capture) recordingAnnotating = await desktopTools.toggleRecordingAnnotation();
      return true;
    } catch (error) { endRecordingDesktop(); throw error; }
  });
  handle('easyshot:record-desktop-progress', value => {
    if (!recordingDesktop) throw new Error('桌面录制控制已结束');
    const parsed = parseRecordingProgress(value), progress = { ...parsed, annotations: recordingAnnotationsEnabled, annotating: recordingAnnotating };
    desktopTools.updateRecordingMonitor(progress);
    desktopShell.updateRecordingControls(progress);
  });
  handle('easyshot:record-desktop-end', () => endRecordingDesktop());
  handle('easyshot:record-region', async value => {
    const id = stringId(value);
    if (!id.startsWith('screen:')) throw new Error('区域录屏请选择屏幕来源；窗口来源支持完整窗口录制');
    return withCapture(parseCaptureOptions(undefined), async () => {
      // Windows takes the pixels from the native preview below, so it asks for no thumbnail at all.
      // macOS still uses the Electron frame, and it has to be that display's own pixel size.
      const chosen = screen.getAllDisplays().find(display => String(display.id) === id.split(':')[1]);
      const sources = await desktopSources({ types: ['screen'], thumbnailSize: process.platform === 'win32' ? { width: 0, height: 0 }
        : nativeDisplaySize(chosen ?? screen.getPrimaryDisplay()) });
      const source = sources.find(s => s.id === id);
      const display = screen.getAllDisplays().find(d => String(d.id) === source?.display_id);
      if (!source || !display) throw new Error('录屏来源已关闭或显示器已断开，请重新选择');
      // Electron creates nonzero thumbnails for every monitor. Windows instead
      // resolves just the chosen display and takes one native cursor-free frame.
      // Keep the existing macOS source/exclusion path unchanged.
      const preview = async () => nativeImage.createFromBuffer(Buffer.from(await captureScreenPreview(
        helperPath('recording-screen'), await nativeDisplayId(String(display.id)))));
      const image = validateImage(process.platform === 'win32'
        ? await (maskDesktop ? desktopMask.capture(preview) : preview()) : source.thumbnail);
      const current = screen.getAllDisplays().find(d => d.id === display.id);
      if (!current || current.scaleFactor !== display.scaleFactor
        || (['x', 'y', 'width', 'height'] as const).some(key => current.bounds[key] !== display.bounds[key])) {
        throw new Error('显示器配置已变化，请重新框选');
      }
      const selected = await desktopTools.select([{ display, image }], 'free', [], true);
      if (!selected) return null;
      checkRecordingDisplay({ sourceId: id, displayId: display.id, scaleFactor: display.scaleFactor, bounds: display.bounds, rect: selected.rect }, screen.getAllDisplays());
      const crop = captureRegionPixels(selected.rect, display.bounds, image.getSize(), selected.aspect);
      const size = image.getSize();
      return parseRecordingRegion({
        sourceId: id, displayId: display.id, scaleFactor: display.scaleFactor, bounds: display.bounds,
        rect: { x: crop.x / size.width * display.bounds.width, y: crop.y / size.height * display.bounds.height, width: crop.width / size.width * display.bounds.width, height: crop.height / size.height * display.bounds.height },
      }, id);
    });
  });
  handle('easyshot:record-prepare', async value => {
    if (capturing || recordingActive || recordingGrant || autoScroll || stoppingScroll) throw new Error('已有截图或录制任务正在进行');
    if (!value || typeof value !== 'object') throw new Error('无效的录制选项');
    const candidate = value as Record<string, unknown>;
    const sourceId = stringId(candidate.sourceId);
    const cameraOnly = candidate.cameraOnly === true;
    if ((!/^(screen|window):/.test(sourceId) && !(cameraOnly && sourceId === 'camera:only')) || typeof candidate.microphone !== 'boolean' || typeof candidate.systemAudio !== 'boolean'
      || (candidate.camera !== undefined && typeof candidate.camera !== 'boolean') || (candidate.cameraOnly !== undefined && typeof candidate.cameraOnly !== 'boolean')) throw new Error('无效的录制选项');
    if (cameraOnly && (sourceId !== 'camera:only' || candidate.camera !== true || candidate.systemAudio || candidate.region !== undefined)) throw new Error('仅摄像头模式需要摄像头，不支持屏幕选区或系统音频');
    const video = parseRecordingVideo(candidate.video);
    const region = candidate.region === undefined ? undefined : parseRecordingRegion(candidate.region, sourceId);
    if (candidate.systemAudio) {
      const support = audioCapabilities(process.platform, process.getSystemVersion(), app.isPackaged);
      if (!support.systemAudio) throw new Error(support.reason);
    }
    capturing = true;
    try {
      if (!cameraOnly) {
        checkCapturePermission();
        const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
        const source = sources.find(s => s.id === sourceId);
        if (!source) throw new Error('录屏来源已关闭，请重新选择');
        if (region) {
          checkRecordingDisplay(region, screen.getAllDisplays());
          if (source.display_id !== String(region.displayId)) throw new Error('录屏来源与显示器不匹配，请重新选择区域');
        }
      }
      if (candidate.microphone && process.platform === 'darwin' && !await systemPreferences.askForMediaAccess('microphone')) throw new Error('麦克风权限被拒绝，请在系统设置中授权后重启应用');
      if (candidate.camera && process.platform === 'darwin' && !await systemPreferences.askForMediaAccess('camera')) throw new Error('摄像头权限被拒绝，请在系统设置中授权后重启应用');
      assertWindowsRecordingPermissions(process.platform, { microphone: candidate.microphone, camera: candidate.camera === true }, media => systemPreferences.getMediaAccessStatus(media));
      microphoneAllowed = candidate.microphone;
      cameraAllowed = candidate.camera === true;
      activeSourceId = sourceId; activeRecordingRegion = region;
      if (cameraOnly) recordingActive = true;
      else recordingGrant = { sourceId, microphone: candidate.microphone, systemAudio: candidate.systemAudio, camera: cameraAllowed, video, region, expires: Date.now() + 30000 };
    } finally { capturing = false; }
  });
  handle('easyshot:record-end', async () => {
    inputCapture.stop(); recordingScreenSource = undefined; recordingScreenCursorFree = false;
    desktopTools.closeRecordingCamera();
    try { await recordingScreen.stop(); }
    finally { recordingGrant = undefined; recordingActive = false; microphoneAllowed = false; cameraAllowed = false; activeSourceId = undefined; activeRecordingRegion = undefined; }
  });
  handle('easyshot:record-begin', () => beginRecording(false));
  handle('easyshot:record-project-begin', setup => beginRecording(true, setup));
  handle('easyshot:record-asset-append', (id, role, bytes) => {
    if (!(bytes instanceof Uint8Array)) throw new Error('无效的录制分块');
    return recordingProjects.append(stringId(id), role, bytes);
  });
  handle('easyshot:record-project-finish', async (id, durationMs, events) => {
    if (typeof durationMs !== 'number') throw new Error('无效的录制时长');
    const clip = await recordingProjects.finish(stringId(id), durationMs, events);
    recordingWriter = undefined; return publishRecordingQuickAccess(clip);
  });
  handle('easyshot:record-project-open', async id => {
    const key = stringId(id);
    if (await recordingProjects.has(key)) {
      const project = await recordingProjects.load(key);
      if (project.edit.timeline?.composition?.frame.image) validateBackground(project.edit.timeline.composition.frame.image);
      return project;
    }
    await recordings.videoPath(key); return null;
  });
  handle('easyshot:record-project-adopt', async id => {
    if (capturing || beginningRecording || recordingActive || recordingWriter) throw new Error('请先结束截图或录制，再升级旧录屏');
    const key = stringId(id);
    if (await recordingProjects.has(key)) throw new Error('该录屏已经是可编辑项目');
    const clip = (await recordings.list()).find(value => value.id === key);
    if (!clip) throw new Error('旧录屏已删除或不存在');
    const path = await recordings.videoPath(key);
    const info = await stat(path);
    if (!info.isFile() || info.size !== clip.bytes) throw new Error('旧录屏文件与索引不一致');
    const video = await probeLegacyRecording(path);
    const sha256 = await fileSha256(path);
    const adopted = await recordingProjects.adopt({ id: key, sourcePath: path, bytes: clip.bytes, sha256, durationMs: clip.durationMs, createdAt: clip.createdAt, video });
    await recordings.remove(key).catch(error => console.error('[EasyShot:legacy-adopt]', error));
    notifyRecordings();
    return adopted;
  });
  handle('easyshot:record-project-import', async () => {
    if (capturing || beginningRecording || recordingActive || recordingWriter) throw new Error('请先结束截图或录制，再导入本地视频');
    const selected = await dialog.showOpenDialog(window, {
      title: t('导入本地视频'),
      properties: ['openFile'],
      filters: [{ name: t('本地视频'), extensions: ['mp4', 'mov', 'm4v', 'webm'] }],
    });
    if (selected.canceled || !selected.filePaths[0]) return null;
    const path = selected.filePaths[0];
    const video = await probeImportedMedia(path);
    const clip = await recordingProjects.importMedia({ sourcePath: path, name: basename(path), ...video });
    notifyRecordings();
    return clip;
  });
  handle('easyshot:record-project-save', (id, edit, revision) => {
    if (typeof revision !== 'number') throw new Error('无效的录屏编辑版本');
    return recordingProjects.save(stringId(id), edit, revision, value => {
      if (value.timeline?.composition?.frame.image) validateBackground(value.timeline.composition.frame.image);
    });
  });
  handle('easyshot:record-project-merge', async ids => {
    if (!Array.isArray(ids)) throw new Error('无效的合并成员列表');
    const clip = await recordingProjects.merge(ids);
    notifyRecordings();
    return clip;
  });
  handle('easyshot:record-project-pending-delete', () => recordingProjects.pendingDeletions());
  handle('easyshot:record-video-overlay-import', id => withTimelineTask(async () => {
    if (capturing || recordingActive || recordingWriter) throw new Error('请先结束录制再导入视频叠加');
    const project = await recordingProjects.load(stringId(id));
    const selected = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: [{ name: 'Local video', extensions: ['webm', 'mp4', 'mov', 'm4v'] }] });
    if (selected.canceled || !selected.filePaths[0]) return null;
    checkTimelineCancellation();
    const path = selected.filePaths[0], info = await stat(path);
    if (!info.isFile() || info.size < 4 || info.size > 100 * 1024 * 1024) throw new Error('视频叠加必须为 4 字节至 100 MB 的本地视频');
    const metadata = await probeVideoOverlay(path);
    return recordingProjects.importVideoOverlay(project.id, await readFile(path), basename(path), metadata);
  }));
  handle('easyshot:studio-speech', (id,track)=>track===undefined?transcribeProject(stringId(id)):
    withSpeechTrack(analysisEngine,track,asset=>recordingProjects.musicPath(stringId(id),asset),
      (file,duration)=>recognizeSpeech(analysisEngine,file,duration)));
  handle('easyshot:ollama-start',startOllama);
  handle('easyshot:model-status',modelStatus);
  handle('easyshot:model-install',installModel);
  handle('easyshot:model-stop',stopModel);
  handle('easyshot:studio-rewrite',studioRewrite);
  handle('easyshot:studio-direction', studioDirection);
  handle('easyshot:studio-identity',(id,ranges,mode,source)=>withTimelineTask(async()=>{
    const project=await recordingProjects.load(stringId(id));
    const decision = await dialog.showMessageBox(window, {
      type: 'question', message: t('允许本次本地人物匹配？'),
      detail: t('仅处理你有权分析的素材。此操作可能比较人脸和身体特征。匹配特征仅在本次辅助进程中使用，项目可保存跟踪路径。结果可能出错。'),
      buttons: [t('取消'), t('已获授权，继续')], defaultId: 0, cancelId: 0,
    });
    if (decision.response !== 1) throw Error(t('已取消人物匹配'));
    checkTimelineCancellation();
    return identityTrack(app.getAppPath(),project,ranges,mode,source,(key,role)=>recordingProjects.assetPath(key,role),
      {cancelled:()=>timelineCancelled || quitting, terminate: value => { musicProbeTermination = value; }});
  }));
  handle('easyshot:studio-beats',async(id,hash,offset)=>{
    if(typeof offset!=='number'||!Number.isSafeInteger(offset)||offset<0||offset>1800000) throw Error('Invalid beat offset');
    const path=hash===null?join(here,'../../dist/studio-score.mp3'):await recordingProjects.audioPath(stringId(id),hash);
    return musicGrid(analysisEngine,path,offset);
  });
  handle('easyshot:studio-dub',(id,raw,preview)=>withTimelineTask(async()=>{
    const project=await recordingProjects.load(stringId(id));
    const data=voiceInput.parse(raw);
    const edge=data.voice!=='clone';
    const choice=await dialog.showMessageBox(window,{
      type:'question',message:t(preview?'试听音色':'生成旁白'),
      detail:t(edge?'文案将发送给微软 Edge 在线语音服务，请确认可以发送。':'仅限本人或获授权的声音，录音在本机处理。')+'\n\n'+data.lines.map(l=>l.text).join('\n').slice(0,400),
      buttons:[t('取消'),t('继续')],defaultId:0,cancelId:0,
    });
    if(choice.response!==1) throw Error(t('已取消旁白'));
    const controller=new AbortController();
    musicProbeTermination=()=>controller.abort();
    try{
      checkTimelineCancellation();
      const {bytes,parts}=await renderVoice(analysisEngine,data,checkTimelineCancellation,controller.signal);
      checkTimelineCancellation();
      if(preview===true) return {preview:bytes};
      const asset=await recordingProjects.importMusic(project.id,bytes,'Voiceover.wav',probeMusic);
      return {asset,parts};
    }finally{musicProbeTermination=undefined;}
  }));
  handle('easyshot:studio-tts',(id,input)=>withTimelineTask(async()=>{
    const project=await recordingProjects.load(stringId(id));
    const bytes=await synthesize(input).catch(()=>{throw Error('Speech synthesis failed');});
    checkTimelineCancellation();
    const wav=bytes.toString('ascii',0,4)==='RIFF';
    return recordingProjects.importMusic(project.id,bytes,wav?'Voiceover.wav':'Voiceover.mp3',probeMusic);
  }));
  handle('easyshot:studio-sound',(id,text)=>withTimelineTask(async()=>{
    const project=await recordingProjects.load(stringId(id));
    if (text !== null) {
      if (typeof text !== 'string' || !text.trim() || text.length > 300) throw Error('Invalid narration');
      const decision = await dialog.showMessageBox(window, {
        type: 'question', message: t('选择旁白来源'),
        detail: t('请导入已获授权的音频，或在配音面板中使用声音库。') + '\n\n' + text,
        buttons: [t('导入已授权录音'), t('取消')], defaultId: 0, cancelId: 1,
      });
      checkTimelineCancellation();
      if (decision.response === 0) {
        const audio = await importLocalAudio(project.id);
        if (!audio) throw Error(t('已取消旁白'));
        return audio;
      }
      throw Error(t('已取消旁白'));
    }
    const bytes=await readFile(join(here,'../../dist/studio-score.mp3'));
    checkTimelineCancellation();
    return recordingProjects.importMusic(project.id,bytes,'Streetlight.mp3',probeMusic);
  }));
  handle('easyshot:studio-review', studioReview);
  handle('easyshot:studio-compare', studioCompare);
  handle('easyshot:studio-vision', studioVision);
  handle('easyshot:studio-models', studioModels);
  handle('easyshot:studio-plan', studioPlan);
  handle('easyshot:record-source-audio',async id=>{
    const project=await recordingProjects.load(stringId(id));
    if(project.sources) return 'compound';
    if(project.media) return project.media.hasAudio?'present':'missing';
    const path=await recordingProjects.assetPath(project.id,'master');
    const text=await runMediaProcess(mediaProbe,['-v','error','-protocol_whitelist','file,pipe',
      '-show_streams','-of','json',path],{cancelled:()=>quitting,terminate:()=>undefined},{timeout:15000});
    const streams:unknown=JSON.parse(text).streams;
    if(!Array.isArray(streams)||!streams.length) throw Error('Invalid recording streams');
    return streams.some(s=>s?.codec_type==='audio')?'present':'missing';
  });
  handle('easyshot:record-analyze', (id, db, minimum,track) => track===undefined?analyzeProject(stringId(id), Number(db), Number(minimum)):
    withSpeechTrack(analysisEngine,track,asset=>recordingProjects.musicPath(stringId(id),asset),
      (file,duration)=>analyzeRecording(analysisEngine,file,duration,Number(db),Number(minimum))));
  handle('easyshot:record-music-import', id => withTimelineTask(async () => {
    if (capturing || recordingActive || recordingWriter) throw new Error('请先结束截图或录制再导入配乐');
    const project = await recordingProjects.load(stringId(id));
    return importLocalAudio(project.id);
  }));
  async function importLocalAudio(projectId: string) {
    const selected = await dialog.showOpenDialog(window, { properties: ['openFile'], filters: [{ name: 'Local audio', extensions: ['wav', 'mp3', 'm4a'] }] });
    if (selected.canceled || !selected.filePaths[0]) return null;
    checkTimelineCancellation();
    const path = selected.filePaths[0], info = await stat(path);
    if (!info.isFile() || info.size < 4 || info.size > MAX_MUSIC_BYTES) throw new Error('本地配乐必须为 4 字节至 100 MB');
    return recordingProjects.importMusic(projectId, await readFile(path), basename(path), probeMusic);
  }
  // Opens an http(s) URL in the user's default browser. Used by the update panel to
  // download the installer when the build is not code-signed (Windows refuses to
  // install an unsigned package in-app, so we hand the download to the browser).
  handle('easyshot:open-external', async (url) => {
    if (typeof url !== 'string') throw new Error('open-external requires a URL string');
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new Error('open-external received a malformed URL'); }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('open-external only allows http(s) URLs');
    await shell.openExternal(parsed.href);
  });
  handle('easyshot:record-project-cleanup', async () => {
    try { await recordingProjects.cleanupDeletions(); }
    finally { notifyRecordings(); }
  });
  handle('easyshot:record-append', (id, bytes) => {
    if (!(bytes instanceof Uint8Array)) throw new Error('无效的录制分块');
    return recordings.append(stringId(id), bytes);
  });
  handle('easyshot:record-finish', async (id, durationMs) => {
    if (typeof durationMs !== 'number') throw new Error('无效的录制时长');
    const clip = await recordings.finish(stringId(id), durationMs);
    recordingWriter = undefined; return publishRecordingQuickAccess(clip);
  });
  for (const operation of ['discard', 'interrupt'] as const) handle(`easyshot:record-${operation}`, async id => {
    const key = stringId(id);
    const owner = recordingWriter?.id === key && recordingWriter.editable ? recordingProjects : recordings;
    await owner[operation](key);
    if (recordingWriter?.id === key) recordingWriter = undefined;
    // Both operations move a staged chunk between “still recording” and “interrupted”, and that is exactly what the
    // library notice counts, so a refused publication only becomes visible here.
    notifyRecordings();
  });
  handle('easyshot:record-interrupted', async () => await recordings.interruptedCount() + await recordingProjects.interruptedCount());
  handle('easyshot:record-list', () => listRecordings());
  handle('easyshot:record-delete', async id => {
    const key = stringId(id);
    try { await removeRecordingEntry(key); } finally { notifyRecordings(); }
  });
  handle('easyshot:export-cancel', () => { timelineCancelled = true;converter.cancel();timelineRenderer.cancel();musicProbeTermination?.(); });
  handle('easyshot:record-preview-release', token => releaseTimelinePreview(stringId(token)));
  handle('easyshot:record-timeline-preview', (id, value, revision) => withTimelineTask(async () => {
    let created = false;
    try {
      const { project, input } = await timelineInput(id, value, revision);
      checkTimelineCancellation();
      await releaseTimelinePreview();
      checkTimelineCancellation();
      const directory = await mkdtemp(join(tmpdir(), 'easyshot-timeline-preview-'));
      const preview = { id: randomUUID(), projectId: project.id, path: join(directory, 'preview.mp4'), directory };
      timelinePreview = preview;created = true;
      checkTimelineCancellation();
      await timelineRenderer.render(input, preview.path, 'mp4', fraction => {
        if (!window.isDestroyed()) window.webContents.send('easyshot:export-progress', { fraction });
      });
      created = false;
      return preview.id;
    } finally {
      if (created) await releaseTimelinePreview();
    }
  }));
  handle('easyshot:record-timeline-export', (id, value, revision, format) => {
    if (format !== 'mp4' && format !== 'gif' && format !== 'wav' && format !== 'm4a' && format !== 'mp3') throw new Error('时间线导出格式无效');
    return withTimelineTask(async () => {
      const { input } = await timelineInput(id, value, revision);
      checkTimelineCancellation();
      const audioOnly = format === 'wav' || format === 'm4a' || format === 'mp3';
      const result = await dialog.showSaveDialog(window, {
        title: audioOnly ? t('导出混合音频 {format}', { format: format.toUpperCase() }) : t('导出时间线 {format}', { format: format.toUpperCase() }),
        defaultPath: join(app.getPath(audioOnly ? 'music' : 'videos'), `EasyShot-${audioOnly ? 'audio' : 'timeline'}-${Date.now()}.${format}`),
        filters: [{ name: audioOnly ? (format === 'wav' ? t('WAV 音频') : format === 'mp3' ? t('MP3 音频') : t('M4A 音频')) : format.toUpperCase(), extensions: [format] }],
      });
      checkTimelineCancellation();
      if (result.canceled || !result.filePath) return null;
      const path = externalRecordingPath(result.filePath.toLowerCase().endsWith(`.${format}`) ? result.filePath : `${result.filePath}.${format}`);
      if (audioOnly) {
        await timelineRenderer.renderAudio(input, path, format, fraction => {
          if (!window.isDestroyed()) window.webContents.send('easyshot:export-progress', { fraction });
        });
      } else {
        await timelineRenderer.render(input, path, format, fraction => {
          if (!window.isDestroyed()) window.webContents.send('easyshot:export-progress', { fraction });
        });
      }
      return path;
    });
  });
  handle('easyshot:record-export', async (id, value) => {
    if (exporting) throw new Error('已有视频导出任务正在进行');
    exporting = true;
    try {
      const recordingId = stringId(id);
      const clip = (await listRecordings()).find(item => item.id === recordingId);
      if (!clip) throw new Error('录制不存在或未完成');
      const options = validateExport(value, clip.durationMs);
      const source = await recordingPath(recordingId);
      const project = process.platform === 'win32' && await recordingProjects.has(recordingId) ? await recordingProjects.load(recordingId) : undefined;
      // Own-asset projects have a validated project clock (including legacy
      // clips explicitly adopted into that project model). Plain legacy clips,
      // imported media and compound sources retain source probing.
      const capturedFps = project?.assets && !project.media && !project.sources ? project.video.fps : undefined;
      const result = await dialog.showSaveDialog(window, {
        title: t('导出 {format}', { format: options.format.toUpperCase() }),
        defaultPath: join(app.getPath('videos'), `EasyShot-${Date.now()}.${options.format}`),
        filters: [{ name: options.format.toUpperCase(), extensions: [options.format] }],
      });
      if (result.canceled || !result.filePath) return null;
      const path = result.filePath.toLowerCase().endsWith(`.${options.format}`) ? result.filePath : `${result.filePath}.${options.format}`;
      externalRecordingPath(path);
      await converter.convert(source, path, options, clip.durationMs, fraction => {
        if (!window.isDestroyed()) window.webContents.send('easyshot:export-progress', { fraction });
      }, capturedFps);
      return path;
    } finally { exporting = false; }
  });
  handle('easyshot:record-gif-create', async (id, quality) => {
    if (exporting) throw new Error('已有视频导出任务正在进行');
    exporting = true;
    try {
      const key = stringId(id);
      const clip = (await listRecordings()).find(item => item.id === key);
      if (!clip) throw new Error('录制不存在或未完成');
      const source = await recordingPath(key);
      const duration = Math.min(60_000, clip.durationMs);
      const options = validateExport({ format: 'gif', start: 0, duration: duration / 1000, ...(quality === undefined ? {} : { quality }) }, clip.durationMs);
      const name = fileNameFor((await appPreferences.get()).naming.template, 'recording', { image: t('截图'), recording: t('录屏') });
      await mkdir(app.getPath('videos'), { recursive: true, mode: 0o700 });
      const path = externalRecordingPath(join(app.getPath('videos'), `${name}-${Date.now()}.gif`));
      await converter.convert(source, path, options, clip.durationMs, fraction => {
        if (!window.isDestroyed()) window.webContents.send('easyshot:export-progress', { fraction });
      });
      inbox?.markOwnWrite(path);
      return path;
    } finally { exporting = false; }
  });
  handle('easyshot:record-save', async id => {
    const key = stringId(id), source = await recordingPath(key);
    const media = await recordingProjects.has(key) ? (await recordingProjects.load(key)).media : undefined;
    return saveRecording(source, window, media?.name);
  });
  handle('easyshot:import', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: t('导入图片'),
      properties: ['openFile'],
      filters: [{ name: t('图片'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    if (result.canceled) return null;
    const path = result.filePaths[0];
    if ((await stat(path)).size > maxBytes) throw new Error('图片文件超过 50 MB，请缩小后重试');
    const image = validateImage(nativeImage.createFromBuffer(await readFile(path)));
    return retain(image, basename(path));
  });
  // Stitching reads the chosen files the way a canvas replacement does: the stack is the new document,
  // so the individual pieces never land in history or replay the after-capture actions.
  handle('easyshot:import-images', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: t('拼接图片'),
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: t('图片'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    if (result.canceled || !result.filePaths.length) return null;
    if (result.filePaths.length < 2) throw new Error('拼接至少需要 2 张图片');
    if (result.filePaths.length > 20) throw new Error('最多拼接 20 张图片');
    const captures: Capture[] = [];
    let total = 0;
    for (const path of result.filePaths) {
      const info = await stat(path);
      total += info.size;
      if (info.size > maxBytes) throw new Error(`${basename(path)} 超过 50 MB，请缩小后重试`);
      if (total > 100 * 1024 * 1024) throw new Error('单次拼接图片总计最多 100 MB');
      const image = validateImage(nativeImage.createFromBuffer(await readFile(path)));
      captures.push({ id: randomUUID(), name: basename(path), createdAt: new Date().toISOString(), ...image.getSize(), dataUrl: `data:image/png;base64,${image.toPNG().toString('base64')}` });
    }
    return captures;
  });
  // Swapping the canvas image must not replay the after-capture actions, so this reads the file without
  // adding it to history or copying and saving it the way an import does.
  handle('easyshot:replace', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: t('替换图片'),
      properties: ['openFile'],
      filters: [{ name: t('图片'), extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    if (result.canceled) return null;
    const path = result.filePaths[0];
    if ((await stat(path)).size > maxBytes) throw new Error('图片文件超过 50 MB，请缩小后重试');
    const image = validateImage(nativeImage.createFromBuffer(await readFile(path)));
    return { id: randomUUID(), name: basename(path), createdAt: new Date().toISOString(), ...image.getSize(), dataUrl: `data:image/png;base64,${image.toPNG().toString('base64')}` };
  });
  handle('easyshot:history', () => store.history(bytes => nativeImage.createFromBuffer(bytes).resize({ width: 240 }).toDataURL()));
  handle('easyshot:open', async value => {
    const id = stringId(value);
    const { record, bytes } = await store.open(id);
    return { ...record, dataUrl: `data:image/png;base64,${bytes.toString('base64')}` };
  });
  handle('easyshot:delete', async value => {
    try { await store.remove(stringId(value), path => shell.trashItem(path)); }
    finally { const status = await store.status(); notifyHistory(status.warning); }
  });
  ipcMain.on('easyshot:start-image-drag', (event, value) => {
    try {
      if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
        throw new Error('拒绝来自未知页面的拖拽请求');
      }
      const image = pngFromData(value);
      const id = quickAccess.prepareSync(image.toPNG());
      if (event.sender.isDestroyed()) throw new Error('编辑窗口已关闭');
      event.sender.startDrag({
        file: quickAccess.forDrag(id),
        icon: image.resize({ width: 72, height: 72, quality: 'best' }),
      });
      event.returnValue = { ok: true };
    } catch (error) {
      console.error('[EasyShot:easyshot:start-image-drag]', error);
      event.returnValue = { ok: false, error: error instanceof Error ? error.message : '无法开始拖拽' };
    }
  });
  // The library drags real files so a chat input or a folder takes the lot at once. The renderer is
  // blocked inside its dragstart until the OLE loop answers, so every step here stays synchronous.
  ipcMain.on('easyshot:start-history-drag', (event, value) => {
    try {
      if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
        throw new Error('拒绝来自未知页面的拖拽请求');
      }
      const items = parseHistoryDragItems(value);
      const files = quickAccess.prepareDragBatch(items.map(item => ({ source: store.imageFile(item.id), name: item.name })));
      const icon = nativeImage.createFromPath(files[0]!);
      if (icon.isEmpty()) throw new Error('无法读取拖拽图片');
      if (event.sender.isDestroyed()) throw new Error('主窗口已关闭');
      event.sender.startDrag({
        file: files[0]!,
        files,
        icon: icon.resize({ width: 72, height: 72, quality: 'best' }),
      });
      event.returnValue = { ok: true };
    } catch (error) {
      console.error('[EasyShot:easyshot:start-history-drag]', error);
      event.returnValue = { ok: false, error: error instanceof Error ? error.message : '无法开始拖拽' };
    }
  });
  handle('easyshot:history-remove', async value => {
    const cards = parseHistoryCards(value);
    // The export guard is checked before anything is trashed, so a busy export cannot half-clear a run.
    if (exporting && cards.some(card => card.kind === 'recording')) throw new Error('请先完成或取消视频导出');
    for (const card of cards) {
      if (card.kind === 'image') await store.remove(card.id, path => shell.trashItem(path));
      else await removeRecordingEntry(card.id);
    }
    const status = await store.status();
    notifyHistory(status.warning);
    if (cards.some(card => card.kind === 'recording')) notifyRecordings();
    return cards.length;
  });
  handle('easyshot:save', async (value, options) => {
    if (options === undefined) return savePng(pngFromData(value), window);
    const encoded = readExportImage(value), image = validateImage(nativeImage.createFromBuffer(encoded.bytes));
    const size = image.getSize(), output = parseImageExport(options, size);
    if (encoded.format !== output.format) throw new Error('导出图片内容与所选格式不一致');
    if (size.width !== output.width || size.height !== output.height) throw new Error('导出图片尺寸与设置不一致');
    const label = output.format === 'png' ? 'PNG' : 'JPEG';
    const name = fileNameFor((await appPreferences.get()).naming.template, 'image', { image: t('截图'), recording: t('录屏') });
    const result = await dialog.showSaveDialog(window, {
      title: t('保存 {label}', { label }), defaultPath: join(app.getPath('pictures'), `${name}.${output.format === 'png' ? 'png' : 'jpg'}`),
      filters: [{ name: t('{label} 图片', { label }), extensions: output.format === 'png' ? ['png'] : ['jpg', 'jpeg'] }],
    });
    if (result.canceled || !result.filePath) return null;
    const path = imageExportPath(result.filePath, output.format);
    inbox?.markOwnWrite(path);
    // The editor paints in sRGB and hands back an untagged canvas PNG; tag it so the saved file
    // reads the same on a wide-gamut display that shows the editor.
    await writeAtomic(path, output.format === 'png' ? tagSrgb(encoded.bytes) : encoded.bytes);
    return path;
  });
  handle('easyshot:copy', value => copyPng(pngFromData(value)));
}

app.whenReady().then(async () => {
  if (!primaryInstance) return;
  logFile = installDiagnosticLog(app.getPath('userData'));
  // One line per run: what the desk looks like to a colour question ("my screenshot is brighter
  // than my screen"), so a support report can be read without asking the user to dump settings.
  logDiagnostic('[EasyShot:display]', JSON.stringify({
    platform: process.platform, electron: process.versions.electron, colorProfile: 'srgb',
    displays: screen.getAllDisplays().map(display => ({
      id: display.id, label: display.label, size: `${display.size.width}x${display.size.height}`,
      scaleFactor: display.scaleFactor, colorDepth: display.colorDepth, rotation: display.rotation,
    })),
  }));
  // One line per run, because a refused capture is almost always a grant that landed on a
  // different bundle: it says which app macOS is being asked about, and what it currently answers.
  if (process.platform === 'darwin') {
    logDiagnostic('[EasyShot:permissions]', JSON.stringify({
      host: app.getPath('exe'), packaged: app.isPackaged,
      screen: systemPreferences.getMediaAccessStatus('screen'),
      accessibility: systemPreferences.isTrustedAccessibilityClient(false),
      ancestors: ancestorChain(),
    }));
  }
  // Development only: a denied dev host has no Screen Recording entry to toggle until it actually
  // asks, so ask on launch instead of making the user wait for the first capture to fail.
  if (!app.isPackaged && process.platform === 'darwin'
    && systemPreferences.getMediaAccessStatus('screen') !== 'granted') requestScreenAccess();
  appPreferences = new AppPreferenceStore(app.getPath('userData'));
  store = new CaptureStore(join(app.getPath('userData'), 'captures'));
  try { await maintainHistory(); }
  catch (error) { console.error('[EasyShot:history-startup]', error); }
  quickAccess = new QuickAccessStore(join(app.getPath('userData'), 'quick-access'));
  framePresets = new FramePresetStore(app.getPath('userData'));
  textPresets = new TextPresetStore(app.getPath('userData'));
  colorPalette = new ColorPaletteStore(app.getPath('userData'));
  recognitionPreferences = new RecognitionPreferenceStore(app.getPath('userData'));
  shortcutPreferences = new ShortcutPreferenceStore(app.getPath('userData'), () => recognitionPreferences.legacyShortcuts());
  recordingPreferences = new RecordingPreferenceStore(app.getPath('userData'));
  appearancePreferences = new AppearancePreferenceStore(app.getPath('userData'));
  await initializeAppearance(appearancePreferences);
  localePreferences = new LocalePreferenceStore(app.getPath('userData'));
  await initializeLocale(localePreferences);
  updatePreferences = new UpdatePreferenceStore(app.getPath('userData'));
  await quickAccess.initialize();
  recordings = new RecordingStore(join(app.getPath('userData'), 'recordings'));
  recordingProjects = new RecordingProjectStore(join(app.getPath('userData'), 'recordings/projects'));
  const root = resourceRoot();
  inputCapture = new InputCapture(helperPath('input'));
  scrollInput = new ScrollInput(helperPath('input'), rect => process.platform === 'win32' ? mapNativeDesktopRect(rect, value => screen.screenToDipRect(null, {
    x: Math.round(value.x), y: Math.round(value.y), width: Math.round(value.width), height: Math.round(value.height),
  })) : rect);
  windowFrames = new WindowFrames({
    inspect: async id => {
      const bounds = await scrollInput.bounds(id);
      return { bounds, physical: mapNativeDesktopRect(bounds, rect => screen.dipToScreenRect(null, {
        x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height),
      })), displays: displaysKey() };
    },
    create: (sourceId, target, signal) => createWindowsWindowFrameWorker(helperPath('desktop'), sourceId, target, signal),
  });
  desktopMask = new DesktopMask(helperPath('desktop'));
  recordingScreen = new RecordingScreen(helperPath('recording-screen'));
  scrollFrames = new ScrollFrames(helperPath('scroll-frames'));
  // The live viewport goes straight to the floating monitor. It is independent of the stitcher: a
  // page that scrolls faster than the matcher can follow still moves in the preview, which is the
  // difference between "waiting for an overlap" and "the capture is frozen".
  scrollFrames.onLive(frame => {
    if (!autoScroll || autoScroll.stopped) return;
    desktopTools.updateScrollMonitorLive(frame);
  });
  const ffmpegRoot = ffmpegResourcePath(root, app.isPackaged);
  analysisEngine = join(ffmpegRoot, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  converter = new MediaConverter(analysisEngine);
  mediaProbe = join(ffmpegRoot, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  timelineRenderer = new RecordingRenderer(join(ffmpegRoot, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'), renderRecordingDecoration, renderRecordingShortcuts, renderRecordingTextLayers, renderRecordingElementLayers);
  // Optional agent control surface: dormant unless a token is supplied by the caller.
  if (process.env.EASYSHOT_API_TOKEN) {
    const apiPort = Number(process.env.EASYSHOT_API_PORT ?? '4319');
    if (!Number.isSafeInteger(apiPort) || apiPort < 1 || apiPort > 65535) throw new Error('EASYSHOT_API_PORT must be a valid port');
    const artifactRoot = join(app.getPath('userData'), 'ai-artifacts');
    await mkdir(artifactRoot, { recursive: true, mode: 0o700 });
    const aiJobs = new JobManager();
    const aiArtifacts = new ArtifactStore(artifactRoot);
    const aiProjects = new AiProjectStore(join(app.getPath('userData'), 'ai-projects'));
    const aiRenderer = new AiRendererService(() => {
      const renderer = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: {
        sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false,
      } });
      renderer.webContents.on('console-message', (_event, _level, message) => console.error('[EasyShot:ai-renderer]', message));
      renderer.webContents.on('render-process-gone', (_event, details) => console.error('[EasyShot:ai-renderer]', details.reason, details.exitCode));
      renderer.webContents.on('did-fail-load', (_event, code, description, url) => console.error('[EasyShot:ai-renderer:load]', code, description, url));
      renderer.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      renderer.webContents.on('will-navigate', event => event.preventDefault());
      return renderer;
    }, 30_000, join(here, '../../dist/ai-render.html'));
    const api = createLocalApiServer({
      port: apiPort,
      token: process.env.EASYSHOT_API_TOKEN,
      log: line => console.log(line),
      mcp: {
        version: app.getVersion(), jobs: aiJobs, artifacts: aiArtifacts, log: line => console.log(line),
        tools: [...createMediaTools({
          listSources: listCaptureSources,
          capture: async ({ target, sourceId, delaySeconds }) => {
            let source: Awaited<ReturnType<typeof captureSource>>;
            if (target === 'fullscreen') {
              const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
              source = await captureSource(`screen:${display.id}`, undefined, { delaySeconds });
            } else if (target === 'active-window') {
              if (!supportsNativeDesktop()) throw new Error('当前平台暂不支持截取当前窗口，请使用「选择来源…」');
              const targetWindow = await scrollInput.activeWindow();
              const display = screen.getDisplayMatching({ x: Math.round(targetWindow.bounds.x), y: Math.round(targetWindow.bounds.y), width: Math.round(targetWindow.bounds.width), height: Math.round(targetWindow.bounds.height) });
              const nativeSize = { width: Math.round(targetWindow.bounds.width * display.scaleFactor), height: Math.round(targetWindow.bounds.height * display.scaleFactor) };
              source = await captureSource(`window:${targetWindow.id}`, nativeSize, { delaySeconds });
            } else {
              source = await captureSource(sourceId, undefined, { delaySeconds });
            }
            if (!source) throw new Error('截图已取消');
            const stored = await storeImage(source.image, source.name);
            return { id: stored.capture.id, name: stored.capture.name, width: stored.capture.width, height: stored.capture.height, createdAt: stored.capture.createdAt, png: stored.png };
          },
          listHistory: () => store.list(),
          openCapture: async id => {
            const opened = await store.open(id);
            return { ...opened.record, png: opened.bytes };
          },
          inspectImage: bytes => validateImage(nativeImage.createFromBuffer(bytes)).getSize(),
          exportImage: async (bytes, output) => {
            const image = validateImage(nativeImage.createFromBuffer(bytes)).resize({ width: output.width, height: output.height, quality: 'best' });
            return output.format === 'jpeg' ? image.toJPEG(output.quality) : tagSrgb(image.toPNG());
          },
          recognize: (bytes, languages, layout, progress) => ocr.recognize(bytes, helperPath('ocr'), progress, languages, layout),
          cancelOcr: () => ocr.cancel(),
          copyImage: bytes => copyPng(validateImage(nativeImage.createFromBuffer(bytes))),
          captureWeb: async (url, signal) => (await webCapture.capture(url, signal)).toPNG(),
          deleteCapture: async id => {
            try { await store.remove(id, path => shell.trashItem(path)); }
            finally { notifyHistory((await store.status()).warning); }
          },
        }, aiArtifacts), ...createEditorTools(aiProjects, { exportProject: (document, options, signal) => aiRenderer.export(document, options, signal) }, aiArtifacts),
        ...createRecordingTools({
          transcribe: transcribeProject,
          analyze: analyzeProject,
          list: () => recordingProjects.list(),
          get: id => recordingProjects.load(id),
          save: async (id, timeline, revision) => {
            const project = await recordingProjects.load(id);
            if (!project) throw new Error('录屏项目不存在');
            return recordingProjects.save(id, { ...project.edit, timeline }, revision);
          },
          render: (id, timeline, revision, format, signal, progress) => withTimelineTask(async () => {
            const { input } = await timelineInput(id, timeline, revision);
            const directory = await mkdtemp(join(tmpdir(), 'easyshot-ai-render-')), target = join(directory, `output.${format}`);
            const cancel = () => { timelineCancelled = true;converter.cancel();timelineRenderer.cancel();musicProbeTermination?.(); };
            signal.addEventListener('abort', cancel, { once: true });
            try {
              if (signal.aborted) cancel();
              if (format === 'mp4' || format === 'gif') await timelineRenderer.render(input, target, format, progress);
              else if (format === 'wav' || format === 'm4a' || format === 'mp3') await timelineRenderer.renderAudio(input, target, format, progress);
              else throw new Error('不支持的录屏导出格式');
              checkTimelineCancellation();
              const bytes = await readFile(target);
              const mimeType = format === 'mp4' ? 'video/mp4' : format === 'gif' ? 'image/gif' : format === 'wav' ? 'audio/wav' : format === 'mp3' ? 'audio/mpeg' : 'audio/mp4';
              return { bytes, mimeType };
            } finally { signal.removeEventListener('abort', cancel);await rm(directory, { recursive: true, force: true }); }
          }),
          importAsset: (id, kind, bytes, name) => withTimelineTask(async () => {
            const project = await recordingProjects.load(id);
            if (!project) throw new Error('录屏项目不存在');
            const directory = await mkdtemp(join(tmpdir(), 'easyshot-ai-asset-')), path = join(directory, kind === 'audio' ? 'asset.audio' : 'asset.video');
            try {
              await writeFile(path, bytes);
              if (kind === 'audio') return await recordingProjects.importMusic(id, bytes, basename(name), probeMusic);
              return await recordingProjects.importVideoOverlay(id, bytes, basename(name), await probeVideoOverlay(path));
            } finally { await rm(directory, { recursive: true, force: true }); }
          }),
          importSource: async (bytes, name) => {
            const directory = await mkdtemp(join(tmpdir(), 'easyshot-ai-source-')), path = join(directory, basename(name));
            try {
              await writeFile(path, bytes, { mode: 0o600 });
              const video = await probeImportedMedia(path);
              const clip = await recordingProjects.adopt({ id: randomUUID(), sourcePath: path, bytes: bytes.length, sha256: await fileSha256(path), durationMs: video.durationMs, createdAt: new Date().toISOString(), video: { width: video.width, height: video.height, fps: video.fps } });
              notifyRecordings();
              return clip;
            } finally { await rm(directory, { recursive: true, force: true }); }
          },
          control: action => recordingControl(action),
          deleteProject: async id => { await removeRecordingEntry(id);notifyRecordings();return true; },
          merge: async ids => { const clip = await recordingProjects.merge(ids);notifyRecordings();return clip; },
        }, aiArtifacts),
        ...createAppTools({
          getSettings: currentSettingsBundle,
          applySettings: async settings => { const bundle = parseSettingsBundle(settings);await applySettingsBundle(bundle);return currentSettingsBundle(); },
          listPresets: async () => ({ frame: await framePresets.list(), text: await textPresets.list(), colors: await colorPalette.list() }),
          saveFramePreset: async (name, value) => { const frame = parseFrameStyle(value);if (frame.image) validateBackground(frame.image);return framePresets.save(name, frame); },
          removeFramePreset: id => framePresets.remove(id),
          saveTextPreset: (name, value) => textPresets.save(name, parseTextStyle(value)),
          removeTextPreset: id => textPresets.remove(id),
          saveColor: value => colorPalette.save(value),
          removeColor: value => colorPalette.remove(value),
          diagnostics: async () => {
            const info = await diagnostics();
            const permissions = await inspectPermissions({
              platform: process.platform,
              mediaAccess: media => systemPreferences.getMediaAccessStatus(media),
              accessibilityTrusted: () => systemPreferences.isTrustedAccessibilityClient(false),
              inputMonitoring: async () => null,
              storageWritable: async () => { try { await access(app.getPath('userData'), constants.W_OK);return true; } catch { return false; } },
            });
            return { version: info.version, electron: info.electron, chrome: info.chrome, node: info.node, platform: info.platform, arch: info.arch, locale: info.locale, appearance: info.appearance, captures: info.captures, recordings: info.recordings, permissions };
          },
          quickAccess: async () => ({ enabled: quickAccess.enabled, recordingEnabled: quickAccess.recordingEnabled, preferences: quickAccess.preferences }),
          setQuickAccess: async (enabled, preferences) => {
            if (preferences !== undefined) { await quickAccess.setPreferences(preferences);desktopTools.quickPreferencesChanged(); }
            if (enabled !== undefined) { await quickAccess.setEnabled(enabled);if (!enabled) desktopTools.closeQuickAccess('image'); }
            return { enabled: quickAccess.enabled, recordingEnabled: quickAccess.recordingEnabled, preferences: quickAccess.preferences };
          },
          showWindow: async () => desktopShell.showWindow(),
          startRecording: async () => { await desktopTools.recordBar(); },
          startScroll: async () => { showMain().webContents.send('easyshot:desktop-action', { type: 'scroll' }); },
          decodeQr: async bytes => {
            const image = validateImage(nativeImage.createFromBuffer(bytes));
            const { width, height } = image.getSize();validateQrSize(width, height);
            const bitmap = image.toBitmap(), rgba = new Uint8ClampedArray(width * height * 4);
            for (let pixel = 0, offset = 0;pixel < width * height;pixel++, offset += 4) {
              rgba[offset] = bitmap[pixel * 4 + 2];rgba[offset + 1] = bitmap[pixel * 4 + 1];rgba[offset + 2] = bitmap[pixel * 4];rgba[offset + 3] = 255;
            }
            return decodeQr(rgba, width, height);
          },
        }, aiArtifacts)],
      },
    });
    localApiServer = { listen: () => api.listen(), close: async () => { await api.close(); await aiRenderer.close(); } };
    await api.listen();
  }
  protocol.handle('easyshot-media', async request => {
    try {
      const url = new URL(request.url);
      if (url.hostname === 'quick' && ['GET', 'HEAD'].includes(request.method)) {
        return recordingMediaResponse(quickAccess.recordingForDrag(url.pathname.slice(1)), request);
      }
      if (url.hostname === 'preview' && ['GET', 'HEAD'].includes(request.method)) {
        const token = recordingId(url.pathname.slice(1));
        if (!timelinePreview || token !== timelinePreview.id) return new Response('Preview expired', { status: 404 });
        return recordingMediaResponse(timelinePreview.path, request);
      }
      if (url.hostname !== 'recording' || !['GET', 'HEAD'].includes(request.method)) return new Response('Forbidden', { status: 403 });
      const parts = url.pathname.slice(1).split('/');
      if (parts.length > 3) return new Response('Forbidden', { status: 403 });
      const [id, role] = parts;
      const path = parts.length === 3 && role === 'audio' ? await recordingProjects.audioPath(id, parts[2])
        : parts.length === 3 ? undefined
        : role === undefined ? await recordingPath(id)
        : /^overlay-[a-f0-9]{64}\.video$/.test(role) ? await recordingProjects.videoOverlayPath(id, role)
          : await recordingProjects.assetPath(id, role);
      if (!path) return new Response('Forbidden', { status: 403 });
      return recordingMediaResponse(path, request);
    } catch (error) {
      console.error('[EasyShot:media]', error);
      return new Response('Recording not found', { status: 404 });
    }
  });
  // macOS paints the main window as a real vibrancy surface; the page adds its veils on top.
  const vibrant = process.platform === 'darwin';
  window = new BrowserWindow({
    // The 1000 × 700 floor is what the editor's layout guarantees need to show every panel control, and a
    // Windows title bar and resize border would otherwise spend ~62 px of it, so the contract is about the
    // web content area on both hosts — macOS already hands the page the full height through hiddenInset.
    width: 1380, height: 900, minWidth: 1000, minHeight: 700, useContentSize: true,
    ...(vibrant ? {
      vibrancy: 'under-window' as const, visualEffectState: 'active' as const, transparent: true,
      // A transparent window drops the native frame, traffic lights included; hiddenInset puts them
      // back above the title row the page draws for itself.
      titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 18, y: 18 },
    } : {}),
    backgroundColor: vibrant ? '#00000000' : windowBackground(appearanceState().theme),
    title: 'EasyShot',
    webPreferences: {
      preload: join(here, '../preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true, backgroundThrottling: false,
    },
  });
  registerAppearanceWindow(window, vibrant);
  registerLocaleWindow(window);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.session.setPermissionCheckHandler((contents, permission, _origin, details) =>
    (desktopTools.isRecordBarCameraPreview(contents) && details.isMainFrame !== false && permission === 'media' && details.mediaType === 'video')
    || contents === window.webContents && details.isMainFrame !== false
    && ((permission === 'display-capture' && activeSourceId !== 'camera:only' && Boolean(recordingGrant || recordingActive))
      || (permission === 'media' && ((microphoneAllowed && details.mediaType === 'audio') || (cameraAllowed && details.mediaType === 'video')))));
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
    const audioOnly = 'mediaTypes' in details && Boolean(details.mediaTypes?.length) && details.mediaTypes?.every(type => type === 'audio') === true;
    const videoOnly = 'mediaTypes' in details && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'video';
    // Electron 44 reports getDisplayMedia as media with an empty mediaTypes array.
    const preparedDisplay = 'mediaTypes' in details && details.mediaTypes?.length === 0
      && recordingGrant !== undefined && Date.now() <= recordingGrant.expires;
    callback((desktopTools.isRecordBarCameraPreview(contents) && details.isMainFrame && permission === 'media' && videoOnly)
      || contents === window.webContents && details.isMainFrame
      && (permission === 'display-capture' ? activeSourceId !== 'camera:only' && Boolean(recordingGrant || recordingActive)
        : permission === 'media' && (preparedDisplay || (microphoneAllowed && audioOnly) || (cameraAllowed && videoOnly))));
  });
  window.webContents.session.setDisplayMediaRequestHandler((request, callback) => {
    const grant = recordingGrant;
    recordingGrant = undefined;
    if (!grant || Date.now() > grant.expires || request.frame !== window.webContents.mainFrame) { callback(null); return; }
    desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } }).then(sources => {
      const source = sources.find(item => item.id === grant.sourceId);
      if (!source) { callback(null); return; }
      if (grant.region) {
        checkRecordingDisplay(grant.region, screen.getAllDisplays());
        if (source.display_id !== String(grant.region.displayId)) throw new Error('录屏显示器来源已变化');
      }
      recordingActive = true;
      callback({ video: source, ...(grant.systemAudio && request.audioRequested ? { audio: 'loopback' as const } : {}) });
    }).catch(error => { console.error('[EasyShot:display-media]', error); callback(null); });
  });
  window.webContents.on('will-prevent-unload', event => {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning', buttons: [t('继续编辑'), t('放弃修改并关闭')], defaultId: 0, cancelId: 0,
      message: t('有尚未保存的修改或录制'), detail: t('关闭会中断正在进行的操作。请先保存图片或停止录制；已完成录屏保留在本地录制列表中。'),
    });
    if (choice === 1) event.preventDefault();
    else quitting = false;
  });
  desktopTools = new DesktopTools({
    preload: join(here, '../preload.cjs'), renderer: join(here, '../../dist/index.html'),
    save: savePng, saveBytes: savePngBytes, copy: copyPng, quickAccess, saveRecording, copyRecording, checkRecordingQuickAccess, checkQuickRestore,
    // Only Windows needs the drag guard: it cancels a panel drag whose drop target (a VM window,
    // typically) never answers, which would otherwise keep the mouse captured.
    dragGuard: () => process.platform === 'win32' ? helperPath('desktop') : undefined,
    quickRestoreChanged: count => {
      desktopShell.setQuickRestoreCount(count);
      if (!window.isDestroyed()) window.webContents.send('easyshot:quick-restore-changed', count);
    },
    editRecording: async id => {
      checkRecordingQuickAccess(false);
      const clip = await recordingClip(id);
      await recordingPath(id);
      showMain().webContents.send('easyshot:desktop-action', { type: 'edit-recording', clip });
    },
    historySnapshot: async () => ({
      images: await store.history(bytes => nativeImage.createFromBuffer(bytes).resize({ width: 240 }).toDataURL()),
      recordings: await recordings.list(),
    }),
    historyImageFile: id => store.imageFile(id),
    copyHistoryImages: async ids => {
      let copied = 0;
      for (const id of ids) { await copyPng(nativeImage.createFromBuffer(await store.read(id))); copied++; }
      return copied;
    },
    deleteHistory: async cards => {
      let removed = 0;
      for (const card of cards) {
        if (card.kind === 'image') {
          try { await store.remove(card.id, path => shell.trashItem(path)); }
          finally { const status = await store.status(); notifyHistory(status.warning); }
        } else await recordings.remove(card.id);
        removed++;
      }
      if (cards.some(card => card.kind === 'recording')) notifyRecordings();
      return removed;
    },
    recordingControl,
    capture: () => {
      void captureRegion(undefined).catch(error => {
        console.error('[EasyShot:record-bar-capture]', error);
        void dialog.showMessageBox({ type: 'error', title: t('无法截图'), message: error instanceof Error ? error.message : String(error) });
      });
    },
    recordBarPreferences: () => recordingPreferences.get(),
    saveRecordBarPreferences: value => recordingPreferences.save(value),
    recordBarAudioCapabilities: () => recordingCapabilities(),
    selectRecordBarTarget: mode => selectRecordBarTarget(mode),
    // Deferred lookups: these two are assigned further down, after the IPC registration, so a shorthand
    // reference here would capture undefined and every call would fail at runtime.
    recordBarWindows: () => recordBarWindows(),
    selectRecordBarWindow: id => selectRecordBarWindow(id),
    recordingAnnotation: input => { if (!window.isDestroyed()) window.webContents.send('easyshot:record-annotation', input); },
    record: (mode, target) => {
      if (mode) liveMainWindow()?.webContents.send('easyshot:desktop-action', { type: 'record', mode, target });
      else showMain().webContents.send('easyshot:desktop-action', { type: 'record' });
    },
    edit: image => { showMain().webContents.send('easyshot:desktop-action', { type: 'edit-pin', png: image.toDataURL() }); },
    editCapture: async id => {
      // Reading the capture takes a moment; the app can finish shutting down inside that window, so
      // the main window is re-checked afterwards instead of trusting it from entry.
      const { record, bytes } = await store.open(id);
      showMain().webContents.send('easyshot:desktop-action', { type: 'edit-capture', capture: { ...record, dataUrl: `data:image/png;base64,${bytes.toString('base64')}` } });
    },
    scrollControl: async action => {
      liveMainWindow()?.webContents.send('easyshot:auto-control', action);
      await stopAutoScroll(action !== 'finish');
    },
  });
  desktopTools.register();
  inbox = new Inbox({
    root: app.getPath('userData'),
    desktop: app.getPath('desktop'),
    systemScreenshotFolder: process.platform === 'win32' ? () => windowsScreenshotFolder(helperPath('desktop')) : undefined,
    ingest: retainInbox,
    onChange: preferences => { if (!window.isDestroyed()) window.webContents.send('easyshot:inbox-changed', preferences); },
  });
  const checkRecordingRegion = () => {
    if (!recordingScreenSource && !recordingDesktop && !activeRecordingRegion) return;
    if (recordedDisplays && recordedDisplays === displaysKey()) return;
    if (recordingScreenSource) {
      desktopTools.closeRecordingMonitor(); desktopTools.closeRecordingCamera(); desktopTools.closeRecordingAnnotation(); desktopTools.closeRecordingDim();
      const error = new Error('录制显示器配置已变化，请重新选择来源；已录制部分会保留');
      console.error('[EasyShot:record-display]', error);
      if (!window.isDestroyed()) window.webContents.send('easyshot:record-input', { type: 'fault', error: error.message });
      return;
    }
    if (recordingDesktop) desktopTools.closeRecordingMonitor();
    if (!activeRecordingRegion) return;
    try { checkRecordingDisplay(activeRecordingRegion, screen.getAllDisplays()); }
    catch (error) {
      recordingGrant = undefined;
      console.error('[EasyShot:record-display]', error);
      if (!window.isDestroyed()) window.webContents.send('easyshot:record-input', { type: 'fault', error: error instanceof Error ? error.message : '录屏显示器配置已变化' });
    }
  };
  screen.on('display-metrics-changed', checkRecordingRegion);
  screen.on('display-removed', checkRecordingRegion);
  screen.on('display-metrics-changed', () => desktopTools.reflowQuickAccess());
  screen.on('display-removed', () => desktopTools.reflowQuickAccess());
  // A virtual / newly attached display can shift the desktop origin and strand the panel off-screen.
  screen.on('display-added', () => desktopTools.reflowQuickAccess());
  window.webContents.on('render-process-gone', () => {
    void windowFrames?.stop().catch(error => console.error('[EasyShot:window-frame-stop]', error));
    endRecordingDesktop();
    recordedDisplays = '';
    recordingScreenSource = undefined;
    void recordingScreen.stop().catch(error => console.error('[EasyShot:record-screen-stop]', error));
    inputCapture.stop(); recordingGrant = undefined; recordingActive = false; microphoneAllowed = false; cameraAllowed = false;
    void stopAutoScroll().catch(error => console.error('[EasyShot:auto-stop]', error));
    void desktopMask.stop().catch(error => console.error('[EasyShot:desktop-mask]', error));
  });
  registerHandlers();
  desktopShell.setup(window, action => window.webContents.send('easyshot:desktop-action', action), () => desktopTools.togglePins(), () => desktopTools.closePins(), () => {
    void desktopTools.restoreQuickAccess().catch(error => {
      console.error('[EasyShot:quick-restore-menu]', error);
      void dialog.showMessageBox({ type: 'error', title: t('无法恢复快捷浮窗'), message: error instanceof Error ? error.message : String(error) });
    });
  }, () => {
    void desktopTools.recordBar().catch(error => {
      console.error('[EasyShot:record-bar]', error);
      void dialog.showMessageBox({ type: 'error', title: t('无法打开录制工具条'), message: error instanceof Error ? error.message : String(error) });
    });
  }, () => { desktopTools.unlockPins(); }, () => {
    void pickColorFromScreen().catch(error => {
      console.error('[EasyShot:pick-color]', error);
      void dialog.showMessageBox({ type: 'error', title: t('无法取色'), message: error instanceof Error ? error.message : String(error) });
    });
  }, () => {
    void desktopTools.toggleHistoryPanel().catch(error => {
      console.error('[EasyShot:history-panel]', error);
      void dialog.showMessageBox({ type: 'error', title: t('无法打开本地历史'), message: error instanceof Error ? error.message : String(error) });
    });
  });
  updates = new UpdateService(updatePreferences, () => {
    if (window.isMinimized()) window.restore();
    window.show(); window.focus();
    window.webContents.send('easyshot:desktop-action', { type: 'update-settings' });
  });
  updates.subscribe(state => { if (!window.isDestroyed()) window.webContents.send('easyshot:update-state', state); });
  await updates.start();
  try { await inbox.initialize(); }
  catch (error) { console.error('[EasyShot:inbox]', error); }
  // The menu bar, the tray and the tool window titles live outside the renderer, so they follow the
  // language broadcast directly instead of waiting for a React re-render.
  onLocaleChange(() => { desktopShell.applyLocale(); desktopTools?.applyLocale(); });
  try { await recognitionPreferences.get(); }
  catch (error) {
    console.error('[EasyShot:recognition-preferences]', error);
    desktopShell.reportRecognitionError(error instanceof Error ? error.message : String(error));
  }
  try { desktopShell.installShortcuts(await shortcutPreferences.get()); }
  catch (error) {
    console.error('[EasyShot:shortcuts]', error);
    desktopShell.reportShortcutError(error instanceof Error ? error.message : String(error));
    desktopShell.installShortcuts(defaultShortcutPreferences());
  }
  window.on('close', event => {
    if (app.isPackaged && desktopShell.getStatus().tray && !quitting) { event.preventDefault(); window.hide(); }
  });
  // Without a tray the close above really closes the window. A floating quick-access or history panel
  // keeps the process alive afterwards, leaving every editor action without a window to open — so a
  // closed main window ends the session instead of stranding those panels.
  window.on('closed', () => { if (!quitting) app.quit(); });
  await window.loadFile(join(here, '../../dist/index.html'), vibrant ? { query: { vibrancy: 'on' } } : undefined);
  warmOcrEngine();
  historyTimer = setInterval(() => {
    void maintainHistory().catch(error => console.error('[EasyShot:history-timer]', error));
  }, 60000);
  historyTimer.unref();
}).catch(error => {
  console.error('[EasyShot:startup]', error);
  dialog.showErrorBox('EasyShot 无法启动', error instanceof Error ? error.message : String(error));
  app.quit();
});

async function stopNativeHelpers(): Promise<void> {
  timelineRenderer?.cancel();
  try {
    await Promise.all([desktopMask?.stop(), scrollInput?.stop(), recordingScreen?.stop(), inbox?.dispose(), (async () => {
      await timelineJob?.catch(error => console.error('[EasyShot:timeline-stop]', error));
      await releaseTimelinePreview();
    })()]);
  } catch (error) { console.error('[EasyShot:native-stop]', error); }
}

app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (historyTimer) clearInterval(historyTimer);
  if (quitting) return;
  quitting = true; event.preventDefault();
  void stopNativeHelpers().finally(() => app.quit());
});
app.on('will-quit', () => { stopOwnedOllama(); void localApiServer?.close().catch(error => console.error('[EasyShot:local-api-stop]', error)); void windowFrames?.stop().catch(error => console.error('[EasyShot:window-frame-stop]', error)); void scrollFrames?.stop().catch(error => console.error('[EasyShot:scroll-stream-stop]', error)); void scrollInput?.stop().catch(error => console.error('[EasyShot:auto-stop]', error)); inputCapture?.stop(); ocr.dispose(); webCapture.cancel(); converter?.cancel(); desktopTools?.dispose(); desktopShell.dispose(); updates?.dispose(); });
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(signal, () => {
  if (inboxSignal) return;
  inboxSignal = true;
  void inbox?.dispose().catch(error => console.error('[EasyShot:inbox-restore]', error)).finally(() => process.exit(0));
});
