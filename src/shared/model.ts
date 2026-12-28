import type { LegacyCredit } from './legacy-media.ts';
import type { ShortcutAction, ShortcutPreferences } from './shortcuts.ts';
import type { UpdatePreferences, UpdateState } from './updates.ts';
export type { UpdatePreferences, UpdateState } from './updates.ts';

export interface Point { x: number; y: number }
export interface Rect extends Point { width: number; height: number }
export type Tool = 'select' | 'crop' | 'arrow' | 'line' | 'rectangle' | 'ellipse' | 'freehand' | 'text' | 'redact' | 'counter' | 'highlight' | 'spotlight';
export type RedactionMode = 'opaque' | 'blur' | 'box-blur' | 'pixelate' | 'random-pixelate';
export type ArrowStyle = 'solid' | 'open' | 'double' | 'curve';
export type LineStyle = 'solid' | 'dashed' | 'dotted';
export type TextVisual = 'plain' | 'bold' | 'italic' | 'underline' | 'outline' | 'shadow' | 'label';
export interface Annotation extends Rect {
  id: string;
  type: Exclude<Tool, 'crop' | 'select'>;
  color: string;
  stroke: number;
  text?: string;
  textVisual?: TextVisual;
  end?: Point;
  arrowStyle?: ArrowStyle;
  control?: Point;
  points?: Point[];
  rotation?: number;
  counter?: number;
  opacity?: number;
  redaction?: RedactionMode;
  strength?: number;
  pixelSeed?: number;
  filled?: boolean;
  cornerRadius?: number;
  lineStyle?: LineStyle;
  imageId?: string;
}
export interface StackedImage { id: string; name: string; width: number; height: number }
// The base layer's name is written into saved documents, so it is a stored sentinel, not display
// copy: the panels translate it at render time and leave a user's own file names alone.
export const originalImageName = '原图';
export interface ImageLayer extends StackedImage { source: string; x: number; y: number; scale: number; rotation: number }
export interface BackgroundImage { source: string; width: number; height: number }
export interface BackgroundImport extends BackgroundImage { encoding: 'png' | 'webp' }
export type Wallpaper = 'aurora' | 'dunes' | 'blueprint' | 'nebula' | 'sunset' | 'lagoon' | 'forest' | 'midnight' | 'blossom';
export type BlurEffect = 'soft' | 'frosted' | 'vivid' | 'dim';
export interface ImageFrameLayout {
  aspect: 'native' | '1:1' | '4:3' | '3:4' | '16:9' | '9:16';
  horizontal: 'left' | 'center' | 'right';
  vertical: 'top' | 'center' | 'bottom';
}
export interface FrameStyle {
  background: 'transparent' | 'solid' | 'gradient' | 'image' | 'wallpaper' | 'blurred';
  color: string;
  colorEnd: string;
  padding: number;
  radius: number;
  shadow: 'none' | 'soft' | 'strong';
  image?: BackgroundImage;
  wallpaper?: Wallpaper;
  blur?: BlurEffect;
  layout?: ImageFrameLayout;
}
export interface FramePreset { id: string; name: string; frame: FrameStyle }
export interface TextStyle { color: string; fontSize: number }
export interface TextPreset { id: string; name: string; style: TextStyle }
export interface ImageExportOptions {
  format: 'png' | 'jpeg';
  width?: number;
  height?: number;
  quality?: number;
  matte?: string;
}
export interface ResolvedImageExport extends ImageExportOptions { width: number; height: number; quality: number; matte: string }
export interface DocumentFlip { horizontal: boolean; vertical: boolean }
export interface MockupStyle {
  presetId: string;
  rotationX: number;
  rotationY: number;
  rotationZ: number;
  perspective: number;
}
export interface EditorDocument {
  source: string;
  width: number;
  height: number;
  crop: Rect;
  annotations: Annotation[];
  frame?: FrameStyle;
  imageStack?: StackedImage[];
  imageLayers?: ImageLayer[];
  spotlightOpacity?: number;
  flip?: DocumentFlip;
  mockup?: MockupStyle;
}
export interface ProjectFile { format: 'easyshot'; version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18; name: string; document: EditorDocument }
export interface CaptureMeta {
  id: string;
  name: string;
  createdAt: string;
  width: number;
  height: number;
}
export interface Capture extends CaptureMeta { dataUrl: string; quickAccess?: boolean; quickAccessError?: string; historyWarning?: string; actionWarning?: string; autoCopied?: boolean; autoSaved?: string }
export interface HistoryItem extends CaptureMeta { thumbnail: string }
export interface CaptureSource {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  thumbnail: string;
  appIcon?: string;
}
export interface CaptureFrame { dataUrl: string; width: number; height: number; displayConfiguration?: string }
/** A live frame already cropped to the stitched region: raw RGBA, no image encoding in between. */
export interface RawCaptureFrame { pixels: ArrayBuffer; width: number; height: number }
export interface ManualScrollStart { frame: CaptureFrame; deadline: number }
export interface ScrollTargetStart extends ManualScrollStart { source: CaptureSource; region: Rect }
export type ScrollControlAction = 'stop' | 'cancel' | 'finish';
export type CaptureAspect = 'free' | '1:1' | '4:3' | '16:9' | '9:16';
export interface CaptureOptions { delaySeconds?: number; aspect?: CaptureAspect; snapWindows?: boolean }
export interface CapturePreferences { capture: Required<CaptureOptions>; retention: { maxCount: number; maxAgeDays: number } }
export interface RetentionPreview { token: string; remove: CaptureMeta[]; bytes: number; remainingCount: number }
export interface HistoryMaintenance { preferences: CapturePreferences; removedCount: number; removedBytes: number; pendingCount: number; warning?: string }
export interface HistoryStorage { count: number; bytes: number }
export interface DiagnosticInfo {
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  arch: string;
  dataDir: string;
  logFile: string;
  locale: string;
  appearance: string;
  captures: HistoryStorage;
  recordings: number;
}
export interface CaptureWindow { id: string; name: string; bounds: Rect }
export interface CaptureWindowTarget { id: string; name: string; rect: Rect }
export interface RecordingClip { id: string; bytes: number; durationMs: number; createdAt: string; editable?: boolean; totalBytes?: number; quickAccessError?: string; compound?: boolean; members?: number; name?: string; imported?: boolean }
export type RecordingQuality = 'low' | 'standard' | 'high';
export type RecordingOutputFormat = 'video' | 'gif';
export interface RecordingVideo { fps: 15 | 30 | 60; width?: number; quality?: RecordingQuality }
export interface RecordingRegion { sourceId: string; displayId: number; bounds: Rect; scaleFactor: number; rect: Rect }
export interface RecordingOptions { sourceId: string; microphone: boolean; systemAudio: boolean; camera?: boolean; cameraOnly?: boolean; video?: RecordingVideo; region?: RecordingRegion }
export type RecordingTargetMode = 'screen' | 'window' | 'region';
export interface RecordingLaunchOptions { cameraDevice: string; retainRaw: boolean; independentCursor: boolean; cameraOnly?: boolean }
export interface RecordingTarget { source: CaptureSource; region?: RecordingRegion; session?: RecordingLaunchOptions }
/** One row of the record bar's window picker: a window that both the native list and the capturer can see. */
export interface RecordWindow { id: string; name: string; thumbnail: string; appIcon?: string; width: number; height: number }
export interface RecordingProgress { state: 'preparing' | 'recording' | 'paused' | 'finishing'; elapsedMs: number; annotating?: boolean; annotations?: boolean; inputUnavailable?: boolean }
export type RecordingControlAction = 'pause' | 'resume' | 'stop' | 'cancel' | 'restart' | 'annotate' | 'clear-annotations' | 'show';
export type RecordingExport = ({ format: 'mp4'; start?: number; duration?: number } | { format: 'gif'; start: number; duration: number }) & { quality?: RecordingQuality };
export interface RecordingShortcutAppearance { position: 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right'; size: number; theme: 'dark' | 'light' }
export type RecordingCameraShape = 'rectangle' | 'rounded' | 'circle';
export interface RecordingClickAppearance { color: string; diameter: number; shape: 'outline' | 'filled'; animation: 'expand-fade' | 'static' }
export interface RecordingEffects { camera: boolean; cameraCorner: 'left' | 'right'; clicks: boolean; shortcuts: boolean; zoom: boolean; clickAppearance?: RecordingClickAppearance; shortcutAppearance?: RecordingShortcutAppearance; cameraShape?: RecordingCameraShape }
export type RecordingAsset = 'master' | 'screen' | 'camera';
export interface RecordingProjectSetup { width: number; height: number; fps: 15 | 30 | 60; effects: RecordingEffects; cursorCapture?: 'independent'; quality?: RecordingQuality }
export type RecordingProjectEvent =
  | { at: number; type: 'pointer' | 'click'; x: number; y: number }
  | { at: number; type: 'shortcut'; label: string }
  | { at: number; type: 'zoom' | 'pointer-leave' | 'pause' };
export interface RecordingClipAnimation { fadeIn: boolean; fadeOut: boolean; duration: number }
export type SpeechWord = { start:number; end:number; text:string };
export type VoiceRequest = {
  voice:string; rate:number; reference?:Uint8Array; transcript?:string;
  lines:{text:string;timing?:{start:number;end:number}}[];
};
export type StudioAPI = {base:string;key:string;model:string};
export type StudioSpeech = StudioAPI & {provider:'azure'|'volc'|'local';voice:string;text:string};
export type ModelStatus={installed:boolean;cached:string[];models:string[]|null;python:boolean;whisper:boolean};
export type StudioDirection={story?:import('./studio-story.ts').Story;weights?:number[];order:number[];seconds:number;look:'natural'|'soft'|'punch';title:string;subtitles:boolean};
export type StudioShot={exactStart?:boolean;critique?:import("./studio-aesthetic.ts").Critique;quality?:number;thumbnail?:number[];at:number;image:string;label:string;x:number;y:number;interest:number};
export type StudioIntent = { kind: 'speed' | 'mute' | 'unmute' | 'reverse' | 'silence' | 'zoom' | 'duck' | 'caption' | 'removeQuote' | 'subtitles' | 'unsupported'; speed?: number; text?: string };
export interface RecordingSegment { start: number; end: number; speed?: number; animation?: RecordingClipAnimation }
export interface RecordingZoom extends RecordingSegment { scale: number; transition: number; x: number; y: number; follow: boolean;
  /** Optional so intervals saved before these controls exist parse and render exactly as before. */
  subject?: {at:number;x:number;y:number}[]; cinematic?: true; enabled?: boolean; followSpeed?: number; focusMargin?: number }
export type RecordingAspectRatio = 'native' | '4:3' | '3:4' | '16:9' | '1:1' | '9:16' | 'custom';
export type RecordingFit = 'contain' | 'cover';
export interface RecordingComposition {
  enabled: boolean; aspect: RecordingAspectRatio; width: number; height?: number; fit?: RecordingFit;
  frame: FrameStyle; zooms: RecordingZoom[];
}
export interface RecordingMusic { bytes: number; sha256: string; durationMs: number; name: string; stock?: LegacyCredit }
export interface RecordingAudioClip { asset: RecordingMusic; volume: number; start: number; offset: number; fadeIn: number; fadeOut: number }
export interface RecordingAudioPart { id: string; start: number; offset: number; duration: number; volume: number; fadeIn: number; fadeOut: number }
export interface RecordingAudio {
  volume: number; muted: boolean; fadeIn: number; fadeOut: number; noiseReduction?: boolean;
  music?: RecordingAudioClip;
  musicParts?: RecordingAudioPart[];
  voiceover?: RecordingAudioClip;
  voiceoverParts?: RecordingAudioPart[];
}
export type RecordingCursorShape = 'arrow' | 'dot' | 'crosshair';
export type RecordingRotation = 0 | 90 | 180 | 270;
export interface RecordingGeometry { rotation: RecordingRotation; flipHorizontal: boolean; flipVertical: boolean }
export interface RecordingAdjust {
  opacity: number; brightness: number; contrast: number; saturation: number; hue: number;
}
/** Picture-level transform: offsets are percentages of the output frame, scale is a percentage. */
export interface RecordingPictureTransform { x: number; y: number; scale: number; rotation: number }
export type RecordingMaskShape = 'linear' | 'mirror' | 'rectangle' | 'ellipse';
/** Position and size are percentages of the output frame; feather is a percentage of the mask edge. */
export interface RecordingMask {
  shape: RecordingMaskShape; x: number; y: number; width: number; height: number; rotation: number; feather: number; invert: boolean;
}
export interface RecordingKeying { color: string; similarity: number; smoothness: number }
export interface RecordingBeauty { smooth: number; whiten: number }
export interface RecordingPicture {
  transform?: RecordingPictureTransform; mask?: RecordingMask; keying?: RecordingKeying; beauty?: RecordingBeauty;
}
export type RecordingTextFont = 'sans' | 'serif' | 'mono' | 'kai' | 'rounded';
export type RecordingTextWeight = 'regular' | 'bold';
export type RecordingTextAlign = 'left' | 'center' | 'right';
export type RecordingAnimationDirection = 'left' | 'right' | 'top' | 'bottom';
export type RecordingAnimationEffect = 'blur' | 'zoom-in' | 'zoom-out' | 'soft-reveal' | 'circle';
export interface RecordingLayerAnimation {
  enter: 'none' | RecordingAnimationDirection; exit: 'none' | RecordingAnimationDirection; duration: number;
  fadeIn?: boolean; fadeOut?: boolean; enterEffect?: RecordingAnimationEffect; exitEffect?: RecordingAnimationEffect;
}
/** A timed caption burned into the finished picture, positioned by fractions of that picture. */
export interface RecordingTextLayer {
  id: string; text: string; start: number; end: number;
  x: number; y: number; size: number; opacity: number;
  font: RecordingTextFont; weight: RecordingTextWeight; italic: boolean; align: RecordingTextAlign;
  color: string; background?: string; backgroundOpacity?: number; outline?: { color: string; width: number }; animation?: RecordingLayerAnimation;
}
export type RecordingElementKind = 'rectangle' | 'ellipse' | 'triangle' | 'line' | 'arrow' | 'speech' | 'emoji' | 'image';
export interface RecordingElementImage { dataUrl: string; width: number; height: number; name: string; stock?: LegacyCredit }
/** A timed vector or system-emoji overlay positioned by the picture's normalized centre. */
export interface RecordingElementLayer {
  id: string; kind: RecordingElementKind; start: number; end: number;
  x: number; y: number; width: number; height: number;
  rotation: number; opacity: number; color: string; value?: string; image?: RecordingElementImage; animation?: RecordingLayerAnimation;
}
export interface RecordingVideoOverlayAsset { fileName: string; bytes: number; sha256: string; durationMs: number; width: number; height: number; name: string; stock?: LegacyCredit }
export interface RecordingVideoOverlayLayer {
  id: string; start: number; end: number;
  // Lane indices prevent visual overlap. Array order still determines compositing order.
  lane?: number;
  x: number; y: number; width: number; height: number; opacity: number; asset: RecordingVideoOverlayAsset;
}
export interface RecordingTimeline {
  source: 'master' | 'screen'; segments: RecordingSegment[];
  camera: { visible: boolean; x: number; y: number; width: number; height: number; shape?: RecordingCameraShape };
  cursor: { visible: boolean; clicks: boolean; size: number; color: string; smoothing?: number; shape?: RecordingCursorShape };
  track?: RecordingTrackState;
  duckMusic?: { start: number; end: number }[];
  audioTrack?: RecordingAudioTrackState;
  videoTrack?: RecordingVideoTrackState;
  composition?: RecordingComposition;
  adjust?: RecordingAdjust;
  picture?: RecordingPicture;
  texts?: RecordingTextLayer[];
  elements?: RecordingElementLayer[];
  videoOverlays?: RecordingVideoOverlayLayer[];
  speed?: number;
  repeat?: number;
  reverse?: boolean;
  crop?: Rect; audio?: RecordingAudio; motionBlur?: number; clickAppearance?: RecordingClickAppearance;
  shortcutAppearance?: RecordingShortcutAppearance; shortcuts?: boolean; quality?: RecordingQuality;
  geometry?: RecordingGeometry;
}
export interface RecordingTrackState { locked: boolean; hidden: boolean; muted: boolean; coverAt?: number }
export interface RecordingAudioTrackState { locked: boolean; muted: boolean }
// Inserted videos contribute no audio to the export, so they only need lock and visibility controls.
export interface RecordingVideoTrackState { locked: boolean; hidden: boolean }
export interface RecordingEdit { trim: { start: number; end: number }; effects: RecordingEffects; timeline?: RecordingTimeline }
export interface RecordingProjectSource { id: string; role: 'master' | 'screen'; durationMs: number; bytes: number; sha256: string }
export interface RecordingProjectMedia {
  fileName: string; name: string; bytes: number; sha256: string;
  width: number; height: number; fps: 15 | 30 | 60; hasAudio: boolean;
}
export interface RecordingProject {
  format: 'easyshot-recording'; version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22 | 23 | 24 | 25 | 26 | 27 | 28 | 29 | 30 | 31 | 32 | 33 | 34 | 35 | 36 | 37 | 38 | 39 | 40 | 41; id: string; revision: number; createdAt: string; durationMs: number;
  cursorCapture?: 'independent';
  video: { width: number; height: number; fps: 15 | 30 | 60; quality?: RecordingQuality };
  assets?: { master: { bytes: number; sha256: string }; screen: { bytes: number; sha256: string }; camera?: { bytes: number; sha256: string } };
  media?: RecordingProjectMedia;
  sources?: RecordingProjectSource[];
  events: RecordingProjectEvent[]; edit: RecordingEdit;
}
// 'error' costs only the input effects; 'fault' means the captured surface is gone and the session must stop.
export type RecordingInput =
  | { type: 'pointer' | 'click'; x: number; y: number; bounds: Rect }
  | { type: 'shortcut'; label: string }
  | { type: 'zoom' }
  | { type: 'error'; error: string }
  | { type: 'fault'; error: string };
export type RecordingDrawingTool = 'pen' | 'rectangle' | 'ellipse' | 'arrow' | 'line' | 'highlighter';
export interface RecordingDrawingSettings { tool: RecordingDrawingTool | 'cursor'; color: string; size: number; lifetimeMs: 0 | 1500 | 3000 | 5000 }
export type RecordingAnnotationInput =
  | { phase: 'start' | 'move' | 'end'; strokeId: string; x: number; y: number; color: string; size: number; tool?: RecordingDrawingTool; lifetimeMs?: RecordingDrawingSettings['lifetimeMs'] }
  | { phase: 'clear' }
  | { phase: 'undo' };
export interface ExportProgress { fraction: number }
export type DesktopAction = { type: 'region' } | { type: 'repeat' } | { type: 'capture' } | { type: 'capture-fullscreen' } | { type: 'capture-active-window' } | { type: 'scroll' } | { type: 'ocr' } | { type: 'qr' } | { type: 'annotate' } | { type: 'whiteboard' } | { type: 'combine-images' } | { type: 'edit-video' } | { type: 'history' } | { type: 'settings' } | { type: 'recognition-settings' } | { type: 'shortcut-settings' } | { type: 'history-settings' } | { type: 'quick-settings' } | { type: 'inbox-settings' } | { type: 'check-updates' } | { type: 'update-settings' } | { type: 'show' } | { type: 'record'; mode?: RecordingTargetMode; target?: RecordingTarget } | { type: 'edit-pin'; png: string } | { type: 'edit-capture'; capture: Capture } | { type: 'edit-recording'; clip: RecordingClip };
export interface ShortcutStatus { action: ShortcutAction; accelerator: string; registered: boolean }
export interface DesktopStatus { tray: boolean; shortcuts: ShortcutStatus[]; error?: string }
export type PermissionStatus = 'granted' | 'denied' | 'not-requested' | 'restricted' | 'unsupported' | 'unknown';
export type PermissionKind = 'screen' | 'storage' | 'microphone' | 'camera' | 'accessibility' | 'input';
export interface PermissionEntry { kind: PermissionKind; status: PermissionStatus }
export type ScrollAxis = 'vertical' | 'horizontal';
export interface ScrollProgress { dataUrl: string; width: number; height: number; frames: number; status?: string; axis?: ScrollAxis }
/** A downscaled JPEG of the newest captured viewport, pushed at the pace of the page rather than the stitch. */
export interface ScrollLivePreview { pixels: ArrayBuffer; width: number; height: number; sequence?: number }
export interface QuickAccessImageEntry { kind: 'image'; id: string; name: string; thumbnail: string; width: number; height: number; origin: 'original' | 'rendered' }
export interface QuickAccessRecordingEntry { kind: 'recording'; id: string; name: string; thumbnail: string; recordingId: string; durationMs: number; bytes: number; editable: boolean }
export type QuickAccessEntry = QuickAccessImageEntry | QuickAccessRecordingEntry;
export type QuickAccessPanelAction = 'edit' | 'copy' | 'save' | 'pin';
export type QuickAccessAnchor = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export interface QuickAccessPreferences {
  size: 'small' | 'medium' | 'large';
  autoCloseSeconds: number;
  swipeToDismiss: boolean;
  // Where a new panel is born: the primary display, or the display the capture came from.
  panelDisplay: 'primary' | 'follow-capture';
  showOverFullScreen: boolean;
  flightAnimation: boolean;
  actions: QuickAccessPanelAction[];
  maxEntries: number;
  anchor: QuickAccessAnchor;
}
export type NamingKind = 'image' | 'recording';
export interface NamingPreferences { template: string }
export interface AfterCapturePreferences {
  copyToClipboard: boolean;
  saveAutomatically: boolean;
  showQuickAccess: boolean;
  openEditor: boolean;
}
export interface CaptureDetailPreferences { format: 'png' | 'jpeg'; quality: number }
export interface HistoryDisplayPreferences {
  filter: 'all' | 'image' | 'recording';
  thumbnailSize: 'compact' | 'comfortable';
}
export interface AnnotationDefaults {
  tool: Exclude<Tool, 'select' | 'crop'>;
  color: string;
  stroke: number;
  arrowStyle: ArrowStyle;
  textVisual: TextVisual;
  shapeFilled: boolean;
  highlightColor: string;
  highlightOpacity: number;
  redactionMode: RedactionMode;
  redactionStrength: number;
}
export interface AppPreferences {
  naming: NamingPreferences;
  afterCapture: AfterCapturePreferences;
  details: CaptureDetailPreferences;
  historyDisplay: HistoryDisplayPreferences;
  annotation: AnnotationDefaults;
}
export interface QuickFlight { token: string; image: string; from: Rect; to: Rect; durationMs: number }
export interface InboxPreferences { systemCapture: boolean; watchDesktop: boolean; clipboard: boolean; folders: string[] }
export interface InboxSystemStatus {
  mode: 'mac-takeover' | 'windows-folder' | 'unsupported';
  supported: boolean;
  folder?: string;
  exists: boolean;
  warning?: string;
}
export type QuickAccessAction = 'copy' | 'save' | 'edit' | 'pin' | 'dismiss' | 'clear' | 'drag' | 'hide' | 'expand';
export type HistoryPanelAction = 'list' | 'copy' | 'delete' | 'open' | 'close' | 'pin' | 'resize';
export interface HistoryPanelCard { kind: 'image' | 'recording'; id: string }
export interface HistoryPanelSnapshot { images: HistoryItem[]; recordings: RecordingClip[] }
export interface ToolWindowData { kind: 'region' | 'color' | 'countdown' | 'pin' | 'scroll' | 'quick' | 'flight' | 'record-controls' | 'record-camera' | 'record-annotation' | 'record-drawing' | 'record-dim' | 'record-bar' | 'history'; dataUrl: string; width: number; height: number; imageWidth: number; imageHeight: number; pinState?: PinActionResult; displayBounds?: Rect; scroll?: ScrollProgress; scrollMode?: 'manual' | 'automatic'; quick?: QuickAccessEntry[]; quickPreferences?: QuickAccessPreferences; flight?: QuickFlight; aspect?: CaptureAspect; snapTargets?: CaptureWindowTarget[]; deadline?: number; recording?: boolean; recordingMode?: RecordingTargetMode; recordingLabel?: string; recordingLaunchOptions?: RecordingLaunchOptions; recordingProgress?: RecordingProgress; recordingDrawingSettings?: RecordingDrawingSettings; countdownSeconds?: number; windowPickImmediate?: boolean; recordingToolbar?: boolean; promptTitle?: string; promptHint?: string; dimBands?: Rect[] }
export type PinAction = 'copy' | 'save' | 'edit' | 'close' | 'toggle-top' | 'opacity' | 'zoom' | 'set-lock' | 'reveal';
export interface PinActionResult { topmost: boolean; opacity: number; locked: boolean; revealed: boolean; saved?: string | null }
export interface AudioCapabilities { systemAudio: boolean; reason: string; independentCursor?: boolean }
export interface OcrTextLine extends Rect { confidence: number; angle: number }
export interface OcrResult { text: string; confidence: number; lines?: OcrTextLine[] }
export interface OcrProgress { status: string; progress: number }
export type OcrLanguage = 'eng' | 'chi_sim' | 'jpn' | 'kor' | 'chi_tra' | 'fra' | 'deu' | 'spa' | 'por' | 'ita' | 'rus' | 'ukr' | 'ara' | 'tha' | 'vie';
export interface RecognitionPreferences {
  languages: OcrLanguage[];
  ocrAction: 'review' | 'copy';
  qrAction: 'review' | 'copy';
}
export interface RecordingPreferences {
  microphone: boolean;
  systemAudio: boolean;
  camera: boolean;
  cameraCorner: 'left' | 'right';
  cameraShape: RecordingCameraShape;
  showCameraMonitor: boolean;
  clicks: boolean;
  clickAppearance: RecordingClickAppearance;
  shortcuts: boolean;
  shortcutAppearance: RecordingShortcutAppearance;
  zoom: boolean;
  sizeMode: 'native' | 'width';
  outputWidth: number;
  fps: RecordingVideo['fps'];
  quality?: RecordingQuality;
  output: RecordingOutputFormat;
  annotations: boolean;
  dimOutsideSelection: boolean;
  stopMotion: boolean;
  stopMotionInterval: number;
  countdownSeconds: 0 | 3 | 5 | 10;
}
export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
export type AppearancePreference = 'system' | 'light' | 'dark';
export type AppearanceTheme = 'light' | 'dark';
export interface AppearanceState { preference: AppearancePreference; theme: AppearanceTheme; error?: string }
export type LocalePreference = 'system' | 'zh-CN' | 'en';
export type AppLocale = 'zh-CN' | 'en';
export interface LocaleState { preference: LocalePreference; locale: AppLocale; error?: string }
export type SpeechLane='original'|'voiceover'|'music';
export type SpeechTrackInput={kind:Exclude<SpeechLane,'original'>;audio:RecordingAudio;duration:number};
export interface DesktopAPI {
  appearanceSnapshot(): Result<AppearanceState>;
  appearance(): Promise<Result<AppearanceState>>;
  setAppearance(value: AppearancePreference): Promise<Result<AppearanceState>>;
  onAppearanceChanged(listener: (state: AppearanceState) => void): () => void;
  localeSnapshot(): Result<LocaleState>;
  locale(): Promise<Result<LocaleState>>;
  setLocale(value: LocalePreference): Promise<Result<LocaleState>>;
  onLocaleChanged(listener: (state: LocaleState) => void): () => void;
  sources(): Promise<Result<CaptureSource[]>>;
  openScreenPermissionSettings(): Promise<Result<void>>;
  openInputPermissionSettings(): Promise<Result<void>>;
  openAccessibilityPermissionSettings(): Promise<Result<void>>;
  openMediaPermissionSettings(permission: 'microphone' | 'camera'): Promise<Result<void>>;
  permissionReport(): Promise<Result<PermissionEntry[]>>;
  openStorageFolder(): Promise<Result<void>>;
  capture(id: string, options?: CaptureOptions): Promise<Result<Capture | null>>;
  captureFullscreen(options?: CaptureOptions): Promise<Result<Capture | null>>;
  captureActiveWindow(options?: CaptureOptions): Promise<Result<Capture | null>>;
  importImage(): Promise<Result<Capture | null>>;
  importImages(): Promise<Result<Capture[] | null>>;
  replaceImage(): Promise<Result<Capture | null>>;
  history(): Promise<Result<HistoryItem[]>>;
  historyStorage(): Promise<Result<HistoryStorage>>;
  clearHistory(): Promise<Result<{ removedCount: number; removedBytes: number }>>;
  appPreferences(): Promise<Result<AppPreferences>>;
  setAppPreferences(value: AppPreferences): Promise<Result<AppPreferences>>;
  onAppPreferencesChanged(listener: (preferences: AppPreferences) => void): () => void;
  diagnostics(): Promise<Result<DiagnosticInfo>>;
  saveDiagnosticReport(): Promise<Result<string | null>>;
  openLogsFolder(): Promise<Result<void>>;
  updateState(): Promise<Result<UpdateState>>;
  checkForUpdates(): Promise<Result<UpdateState>>;
  downloadUpdate(): Promise<Result<UpdateState>>;
  installUpdate(): Promise<Result<void>>;
  setUpdatePreferences(value: UpdatePreferences): Promise<Result<UpdateState>>;
  onUpdateState(listener: (state: UpdateState) => void): () => void;
  exportSettings(): Promise<Result<string | null>>;
  importSettings(): Promise<Result<{ version: number } | null>>;
  resetSettings(): Promise<Result<void>>;
  capturePreferences(): Promise<Result<CapturePreferences>>;
  previewCapturePreferences(value: CapturePreferences): Promise<Result<RetentionPreview>>;
  saveCapturePreferences(value: CapturePreferences, token: string): Promise<Result<HistoryMaintenance>>;
  maintainHistory(): Promise<Result<HistoryMaintenance>>;
  historyStatus(): Promise<Result<{ pendingCount: number; warning?: string }>>;
  onHistoryChanged(listener: (warning?: string) => void): () => void;
  openCapture(id: string): Promise<Result<Capture>>;
  deleteCapture(id: string): Promise<Result<void>>;
  saveImage(dataUrl: string, options?: ImageExportOptions): Promise<Result<string | null>>;
  copyImage(dataUrl: string): Promise<Result<void>>;
  startImageDrag(dataUrl: string): void;
  startHistoryDrag(items: { id: string; name: string }[]): void;
  removeHistoryItems(cards: HistoryPanelCard[]): Promise<Result<number>>;
  openProject(): Promise<Result<ProjectFile | null>>;
  saveProject(project: ProjectFile): Promise<Result<string | null>>;
  importBackground(): Promise<Result<BackgroundImport | null>>;
  framePresets(): Promise<Result<FramePreset[]>>;
  textPresets(): Promise<Result<TextPreset[]>>;
  saveTextPreset(name: string, style: TextStyle): Promise<Result<TextPreset[]>>;
  deleteTextPreset(id: string): Promise<Result<TextPreset[]>>;
  saveFramePreset(name: string, frame: FrameStyle): Promise<Result<FramePreset[]>>;
  deleteFramePreset(id: string): Promise<Result<FramePreset[]>>;
  colorPalette(): Promise<Result<string[]>>;
  saveFavoriteColor(color: string): Promise<Result<string[]>>;
  deleteFavoriteColor(color: string): Promise<Result<string[]>>;
  captureFrame(id: string, scrollPreview?: boolean): Promise<Result<CaptureFrame>>;
  startScrollTarget(): Promise<Result<ScrollTargetStart | null>>;
  startManualScroll(id: string, region: Rect, size: { width: number; height: number }): Promise<Result<ManualScrollStart>>;
  // The deadline is handed back so the renderer's own loop expires exactly when the capture side does;
  // the allowance differs per platform because a macOS window frame costs far more than a Windows one.
  startAutoScroll(id: string, region: Rect, size: { width: number; height: number }): Promise<Result<{ deadline: number }>>;
  stepAutoScroll(): Promise<Result<void>>;
  autoScrollFrame(): Promise<Result<CaptureFrame | RawCaptureFrame>>;
  stopAutoScroll(): Promise<Result<void>>;
  updateAutoScroll(progress: ScrollProgress): Promise<Result<void>>;
  // Diagnostics for one capture step: the offset the matcher accepted and how much it added. Written
  // to the main log so a session can be diagnosed without a debugger attached.
  scrollTrace(trace: { offset?: number; added?: number; width?: number; height?: number; misses?: number; expected?: number; error?: string; note?: string }): Promise<Result<void>>;
  onAutoScrollControl(listener: (action: ScrollControlAction) => void): () => void;
  onAutoScrollProgress(listener: (progress: ScrollProgress) => void): () => void;
  onScrollLive(listener: (frame: ScrollLivePreview) => void): () => void;
  scrollMonitorAction(action: ScrollControlAction): Promise<Result<void>>;
  scrollReveal(): Promise<Result<void>>;
  retainImage(dataUrl: string, name: string, scrollCapture?: boolean): Promise<Result<Capture>>;
  createWhiteboard(): Promise<Result<Capture>>;
  captureWeb(url: string): Promise<Result<Capture>>;
  cancelWebCapture(): Promise<Result<void>>;
  recognitionPreferences(): Promise<Result<RecognitionPreferences>>;
  setRecognitionPreferences(value: RecognitionPreferences): Promise<Result<RecognitionPreferences>>;
  shortcutPreferences(): Promise<Result<ShortcutPreferences>>;
  setShortcutPreferences(value: ShortcutPreferences): Promise<Result<ShortcutPreferences>>;
  recognizeText(dataUrl: string, languages?: OcrLanguage[], layout?: boolean): Promise<Result<OcrResult>>;
  cancelOcr(): Promise<Result<void>>;
  onOcrProgress(listener: (progress: OcrProgress) => void): () => void;
  openRecognitionViewer(kind: 'ocr' | 'qr', dataUrl: string): Promise<Result<void>>;
  getRecognitionJob(uuid: string): Promise<Result<{ kind: 'ocr' | 'qr'; dataUrl: string; pinnable: boolean } | null>>;
  setRecognitionViewerPinned(pinned: boolean): Promise<Result<boolean>>;
  viewerCopyText(text: string): Promise<Result<void>>;
  copyText(text: string): Promise<Result<void>>;
  audioCapabilities(): Promise<Result<AudioCapabilities>>;
  startInputCapture(sourceId: string): Promise<Result<void>>;
  stopInputCapture(): Promise<Result<void>>;
  onRecordingInput(listener: (event: RecordingInput) => void): () => void;
  prepareRecording(options: RecordingOptions): Promise<Result<void>>;
  beginRecordingScreen(sourceId: string, fps: 15 | 30 | 60, cursorFree?: boolean): Promise<Result<void>>;
  nextRecordingScreenFrame(): Promise<Result<void>>;
  onRecordingScreenFrame(listener: (bytes: Uint8Array) => void): () => void;
  showRecordingCamera(corner: 'left' | 'right', ratio: number): Promise<Result<void>>;
  updateRecordingCamera(bytes: Uint8Array): Promise<Result<void>>;
  onRecordingCameraFrame(listener: (url: string) => void): () => void;
  selectRecordingTarget(mode: RecordingTargetMode): Promise<Result<RecordingTarget | null>>;
  openRecordingToolbar(error?: string): Promise<Result<void>>;
  selectRecordBarTarget(mode: RecordingTargetMode): Promise<Result<RecordingTarget | null>>;
  recordBarWindows(): Promise<Result<RecordWindow[]>>;
  recordBarPickWindow(id: string): Promise<Result<RecordingTarget>>;
  recordBarAction(action: 'screen' | 'window' | 'region' | 'camera' | 'screenshot' | 'more' | 'close', session?: RecordingLaunchOptions): Promise<Result<void>>;
  resizeRecordBar(height: number): Promise<Result<void>>;
  recordBarPreferences(): Promise<Result<RecordingPreferences>>;
  saveRecordBarPreferences(value: RecordingPreferences): Promise<Result<RecordingPreferences>>;
  recordBarAudioCapabilities(): Promise<Result<AudioCapabilities>>;
  recordBarPreview(): Promise<Result<{ name: string; thumbnail: string }>>;
  setRecordBarCameraPreview(enabled: boolean): Promise<Result<void>>;
  revealMainWindow(): Promise<Result<void>>;
  beginRecordingDesktop(sourceId: string, annotations?: boolean, dimOutsideSelection?: boolean): Promise<Result<boolean>>;
  updateRecordingDesktop(progress: RecordingProgress): Promise<Result<void>>;
  endRecordingDesktop(): Promise<Result<void>>;
  recordingControl(action: RecordingControlAction): Promise<Result<void>>;
  onRecordingControl(listener: (action: RecordingControlAction) => void): () => void;
  onRecordingProgress(listener: (progress: RecordingProgress) => void): () => void;
  recordAnnotationInput(input: RecordingAnnotationInput): Promise<Result<void>>;
  setRecordingDrawingSettings(settings: RecordingDrawingSettings): Promise<Result<RecordingDrawingSettings>>;
  onRecordingDrawingSettings(listener: (settings: RecordingDrawingSettings) => void): () => void;
  onRecordingAnnotation(listener: (input: RecordingAnnotationInput) => void): () => void;
  onRecordingAnnotationClear(listener: () => void): () => void;
  selectRecordingRegion(sourceId: string): Promise<Result<RecordingRegion | null>>;
  endRecordingCapture(): Promise<Result<void>>;
  beginRecording(): Promise<Result<string>>;
  beginRecordingProject(setup: RecordingProjectSetup): Promise<Result<string>>;
  appendRecordingAsset(id: string, asset: RecordingAsset, chunk: Uint8Array): Promise<Result<{ limitReached: boolean }>>;
  finishRecordingProject(id: string, durationMs: number, events: RecordingProjectEvent[]): Promise<Result<RecordingClip>>;
  createRecordingGif(id: string, quality?: RecordingQuality): Promise<Result<string>>;
  recordingProject(id: string): Promise<Result<RecordingProject | null>>;
  importRecordingProject(): Promise<Result<RecordingClip | null>>;
  adoptRecordingProject(id: string): Promise<Result<RecordingClip>>;
  saveRecordingEdit(id: string, edit: RecordingEdit, revision: number): Promise<Result<RecordingProject>>;
  mergeRecordingProjects(ids: string[]): Promise<Result<RecordingClip>>;
  studioSpeech(id:string,track?:SpeechTrackInput): Promise<Result<SpeechWord[]>>;
  modelStatus():Promise<Result<ModelStatus>>;
  startOllama():Promise<Result<void>>;
  installModel(name:string):Promise<Result<boolean>>;
  stopModel():Promise<Result<void>>;
  studioRewrite(model:string,input:{brief:string;kind:'顺叙'|'倒叙'|'插叙';captions:string[];slots:number[][];previous:number[];feedback:string}):Promise<Result<import('./studio-plot.ts').Plot>>;
  studioDirection(model:string,prompt:string,labels:string[]):Promise<Result<StudioDirection>>;
  studioIdentity(id:string,ranges:{member:number;start:number;end:number}[],mode:string,source:string):Promise<Result<[number,number,number][][]>>;
  studioBeats(id:string,hash:string|null,offset:number):Promise<Result<{beats:number[];duration:number}>>;
  studioDub(id:string,input:VoiceRequest,preview:boolean):Promise<Result<{preview:Uint8Array}|{asset:RecordingMusic;parts:RecordingAudioPart[]}>>;
  studioTTS(id:string, input:StudioSpeech):Promise<Result<RecordingMusic>>;
  studioSound(id:string,text:string|null):Promise<Result<RecordingMusic>>;
  studioCompare(model:string,frames:string[],prompt:string):Promise<Result<{winner:number;reason:string}>>;
  studioReview(model:string,images:string[],prompt:string):Promise<Result<{composition?:number;coherence?:number;storytelling?:number;issue:'clear'|'dark'|'bright'|'cropped'|'unreadable'|'offBrief';note:string}>>;
  studioVision(model:string,images:string[],prompt:string):Promise<Result<Omit<StudioShot,'at'|'image'>[]>>;
  studioModels(): Promise<Result<string[]>>;
  studioPlan(model: string, prompt: string, context?: {speed:number; muted:boolean; reverse:boolean; clips:number; titles:number; previous:string}, api?:StudioAPI): Promise<Result<StudioIntent[]>>;
  recordingSourceAudio(id:string):Promise<Result<'present'|'missing'|'compound'>>;
  analyzeRecording(id: string, db: number, minimum: number, track?:SpeechTrackInput): Promise<Result<{ silence: {start:number; end:number}[]; activity: {start:number; end:number}[] }>>;
  importRecordingMusic(id: string): Promise<Result<RecordingMusic | null>>;
  importRecordingVideoOverlay(id: string): Promise<Result<RecordingVideoOverlayAsset | null>>;
  pendingRecordingDeletions(): Promise<Result<number>>;
  cleanupRecordingDeletions(): Promise<Result<void>>;
  previewRecordingTimeline(id: string, timeline: RecordingTimeline, revision: number): Promise<Result<string>>;
  releaseRecordingPreview(token: string): Promise<Result<void>>;
  exportRecordingTimeline(id: string, timeline: RecordingTimeline, revision: number, format: 'mp4' | 'gif' | 'wav' | 'm4a' | 'mp3'): Promise<Result<string | null>>;
  appendRecording(id: string, chunk: Uint8Array): Promise<Result<{ limitReached: boolean }>>;
  finishRecording(id: string, durationMs: number): Promise<Result<RecordingClip>>;
  discardRecording(id: string): Promise<Result<void>>;
  interruptRecording(id: string): Promise<Result<void>>;
  interruptedRecordings(): Promise<Result<number>>;
  recordings(): Promise<Result<RecordingClip[]>>;
  onRecordingsChanged(listener: () => void): () => void;
  saveRecording(id: string): Promise<Result<string | null>>;
  exportRecording(id: string, options: RecordingExport): Promise<Result<string | null>>;
  cancelExport(): Promise<Result<void>>;
  onExportProgress(listener: (progress: ExportProgress) => void): () => void;
  deleteRecording(id: string): Promise<Result<void>>;
  captureRegion(options?: CaptureOptions): Promise<Result<Capture | null>>;
  repeatRegion(options?: CaptureOptions): Promise<Result<Capture | null>>;
  hasRepeatRegion(): Promise<Result<boolean>>;
  captureRecognitionRegion(kind: 'ocr' | 'qr'): Promise<Result<CaptureFrame | null>>;
  pinImage(dataUrl: string): Promise<Result<void>>;
  desktopStatus(): Promise<Result<DesktopStatus>>;
  onDesktopAction(listener: (action: DesktopAction) => void): () => void;
  toolWindowData(): Promise<Result<ToolWindowData>>;
  selectRegion(region: Rect, aspect?: CaptureAspect, windowId?: string): Promise<Result<void>>;
  cancelRegion(): Promise<Result<void>>;
  pickColorAt(x: number, y: number): Promise<Result<string>>;
  cancelColorPick(): Promise<Result<void>>;
  pinAction(action: PinAction, value?: number | boolean): Promise<Result<PinActionResult>>;
  onPinStateChanged(listener: (state: PinActionResult) => void): () => void;
  quickAccessEnabled(): Promise<Result<boolean>>;
  setQuickAccessEnabled(enabled: boolean): Promise<Result<void>>;
  recordingQuickAccessEnabled(): Promise<Result<boolean>>;
  setRecordingQuickAccessEnabled(enabled: boolean): Promise<Result<void>>;
  recordingPreferences(): Promise<Result<RecordingPreferences>>;
  setRecordingPreferences(value: RecordingPreferences): Promise<Result<RecordingPreferences>>;
  sendRecordingQuickAccess(id: string): Promise<Result<void>>;
  sendQuickAccess(dataUrl: string, name: string, captureId: string): Promise<Result<void>>;
  quickAccessAction(action: QuickAccessAction, id?: string): Promise<Result<string | null | void>>;
  onQuickAccessChanged(listener: (entries: QuickAccessEntry[]) => void): () => void;
  quickAccessPreferences(): Promise<Result<QuickAccessPreferences>>;
  setQuickAccessPreferences(preferences: QuickAccessPreferences): Promise<Result<QuickAccessPreferences>>;
  quickAccessRestoreCount(): Promise<Result<number>>;
  restoreQuickAccess(): Promise<Result<number>>;
  quickAccessActivity(paused: boolean, resumeDrag?: boolean): Promise<Result<void>>;
  quickAccessResize(height: number): Promise<Result<void>>;
  quickAccessMove(dx: number, dy: number): Promise<Result<void>>;
  historyPanel(action: 'list'): Promise<Result<HistoryPanelSnapshot>>;
  historyPanel(action: 'copy' | 'delete', cards: HistoryPanelCard[]): Promise<Result<number>>;
  historyPanel(action: 'open', card: HistoryPanelCard): Promise<Result<void>>;
  historyPanel(action: 'pin', pinned: boolean): Promise<Result<void>>;
  historyPanel(action: 'resize', size: { width: number; height: number }): Promise<Result<void>>;
  historyPanel(action: 'close'): Promise<Result<void>>;
  // Same contract as `startHistoryDrag`, but the panel is its own window: the main process answers the
  // synchronous call while the renderer's dragstart is still on the stack.
  startHistoryPanelDrag(items: { id: string; name: string }[]): void;
  onQuickAccessPreferencesChanged(listener: (preferences: QuickAccessPreferences) => void): () => void;
  onQuickAccessRestoreChanged(listener: (count: number) => void): () => void;
  onQuickExpandRequest(listener: () => void): () => void;
  quickFlightMeasure(token: string, rect: Rect): Promise<Result<void>>;
  quickFlightReady(token: string): Promise<Result<void>>;
  quickFlightFinished(token: string): Promise<Result<void>>;
  onQuickFlightStart(listener: (request: { token: string; entryId: string }) => void): () => void;
  onQuickFlightEnd(listener: (token: string) => void): () => void;
  desktopMaskStatus(): Promise<Result<{ supported: boolean; enabled: boolean }>>;
  setDesktopMaskEnabled(enabled: boolean): Promise<Result<void>>;
  inboxPreferences(): Promise<Result<InboxPreferences>>;
  inboxSystemStatus(): Promise<Result<InboxSystemStatus>>;
  setInboxPreferences(value: InboxPreferences): Promise<Result<InboxPreferences>>;
  chooseInboxFolder(): Promise<Result<string | null>>;
  onInboxChanged(listener: (preferences: InboxPreferences) => void): () => void;
  updateState(): Promise<Result<UpdateState>>;
  checkForUpdates(): Promise<Result<UpdateState>>;
  downloadUpdate(): Promise<Result<UpdateState>>;
  installUpdate(): Promise<Result<void>>;
  setUpdatePreferences(value: UpdatePreferences): Promise<Result<UpdateState>>;
  onUpdateState(listener: (state: UpdateState) => void): () => void;
  openExternal(url: string): Promise<Result<void>>;
}
