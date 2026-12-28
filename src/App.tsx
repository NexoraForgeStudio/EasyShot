import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { FlipHorizontal, FlipVertical, CornersOut, Minus, AppWindow, ArrowClockwise, ArrowCounterClockwise, ArrowLeft, ArrowUpRight, CaretDown, ChalkboardSimple, CheckCircle, Circle, ClockCounterClockwise, Copy, Crop, Cube, Cursor, DotsThree, Eye, EyeSlash, Flashlight, FloppyDisk, FolderOpen, FrameCorners, GearSix, GridFour, HandGrabbing, Images, ImageSquare, LineSegment, ListBullets, Magnet, MagnifyingGlass, Monitor, PencilSimple, Plus, Rows, Scan, ShareNetwork, ShieldCheck, SidebarSimple, Square, Stack, TextT, Timer, Trash, WarningCircle, X, Record, TextAa, ArrowsDownUp, PushPin, Highlighter, ListNumbers } from '@phosphor-icons/react';
import { commit, createTimeline, cropDocument, cropInputRect, cropRatio, cropSelection, documentLayout, documentLayoutPoint, documentPoint, documentVector, ellipseRect, flipDocument, freehandBounds, imageAtPoint, maxDrawingPoints, maxFreehandPoints, normalizeRect, redo, smoothFreehandPoints, undo } from './shared/editor';
import type { CropAspect, Timeline } from './shared/editor';
import type { Annotation, AppPreferences, ArrowStyle, Capture, CaptureAspect, CaptureOptions, CaptureSource, EditorDocument, FrameStyle, HistoryItem, ImageExportOptions, LineStyle, MockupStyle, Point, RecordingClip, RecordingTargetMode, Rect, RedactionMode, Result, TextStyle, Tool } from './shared/model';
import { originalImageName } from './shared/model';
import { defaultAppPreferences } from './shared/app-preferences';
import { parseTextStyle, textVisualMetrics } from './shared/text-style';
import { useLocale } from './locale';
import { t } from './shared/messages';
import { formatDate, formatDateTime } from './shared/format';
import { createPixelSeed, parsePixelSeed } from './shared/redaction';
import { ocrTextLines, sensitiveRegions } from './shared/sensitive';
import type { TextVisual } from './shared/model';
import { mediaHistory } from './shared/history';
import type { MediaHistoryEntry } from './shared/history';
import { browseHistory, cardsInBox, groupHistory, marqueeBox, selectRange, sortHistory, toggleCard } from './shared/history-browser';
import type { HistoryGrouping, HistorySort, HistorySpan } from './shared/history-browser';
import { TextPresetControls } from './components/TextPresetControls';
import { captureAspects } from './shared/desktop';
import { appendImageToLayout, composeImageLayout, composeImageStack, loadImage, loadImageLayerAssets, prepareImageLayout, readStackImage, renderDocument, renderImageExport } from './render';
import { CodeToolsPanel } from './components/CodeToolsPanel';
import { SettingsPanel } from './components/SettingsPanel';
import type { SettingsTab } from './components/SettingsPanel';
import { BrandMark } from './components/BrandMark';
import { RecorderPanel } from './components/RecorderPanel';
import { warmRecordingEncoder } from './recorder';
import { ScrollPanel } from './components/ScrollPanel';
import { PermissionHelp, PermissionSummary } from './components/PermissionHelp';
import { FrameControls } from './components/FrameControls';
import { ColorControl } from './components/ColorControl';
import { HighlightHeightControls } from './components/HighlightHeightControls';
import { ImageExportControls } from './components/ImageExportControls';
import { AnnotationControls, AnnotationStyleControls, ArrowStyleField, CornerRadiusField, LineStyleSelector, RedactionFields, SpotlightFields, TextVisualField } from './components/AnnotationControls';
import { annotationBounds, annotationFont, annotationFontSize, applyTextEdit, createCounter, deleteAnnotations, editAnnotation, hitTestAnnotations, reorderAnnotation, resizeAnnotation, resizeBounds, resizeFromHandle, rotateAnnotation, rotatedBounds, rotatePoint, rotationCenter, setArrowStyle, setSpotlightOpacity, translateAnnotation, translateAnnotations } from './shared/annotations';
import { projectVersion } from './shared/project';
import type { AnnotationOrder, AnnotationProperties, ResizeHandle } from './shared/annotations';
import { annotationNodes, editAnnotationNode, insertAnnotationNode, removeAnnotationNode, transformAnnotationGroup } from './shared/annotation-group';
import { GroupTransformControls } from './components/GroupTransformControls';
import { PathNodeControls } from './components/PathNodeControls';
import { ImageLayoutControls } from './components/ImageLayoutControls';
import { InlineTextEditor } from './components/InlineTextEditor';
import { InfoTip } from './components/InfoTip';
import { hitTestImageLayers, reorderImageLayer, snapImagePosition, transformImageLayer } from './shared/image-layout';
import type { ImagePose } from './shared/image-layout';
import { rotateDocumentGeometry } from './shared/document-rotation';
import { mockupForPreset } from './shared/mockup';
import type { MockupPreset } from './shared/mockup';
import { MockupControls, MockupPresetStrip } from './components/MockupControls';
import { RecordingLibraryThumbnail } from './components/RecordingLibraryThumbnail';

const tools = [
  { id: 'select', label: '选择', key: 'V', icon: Cursor },
  { id: 'rectangle', label: '矩形', key: 'R', icon: Square },
  { id: 'ellipse', label: '圆形', key: 'E', icon: Circle },
  { id: 'arrow', label: '箭头', key: 'A', icon: ArrowUpRight },
  { id: 'line', label: '直线', key: 'L', icon: LineSegment },
  { id: 'text', label: '文字', key: 'T', icon: TextT },
  { id: 'freehand', label: '自由画笔', key: 'P', icon: PencilSimple },
  { id: 'highlight', label: '荧光笔', key: 'H', icon: Highlighter },
  { id: 'spotlight', label: '聚光', key: 'S', icon: Flashlight },
  { id: 'counter', label: '计数', key: 'N', icon: ListNumbers },
  { id: 'redact', label: '打码', key: 'B', icon: EyeSlash },
  { id: 'crop', label: '裁剪', key: 'C', icon: Crop },
] as const;
const cropFields = [['x', '横向位置'], ['y', '纵向位置'], ['width', '宽度'], ['height', '高度']] as const;
const colors = [{ name: '朱红', value: '#ed5b45' }, { name: '青绿', value: '#087f72' }, { name: '蓝色', value: '#3478d4' }, { name: '紫色', value: '#8556c8' }, { name: '黑色', value: '#171717' }, { name: '白色', value: '#ffffff' }];
const unwrap = <T,>(result: Result<T>): T => { if (!result.ok) throw new Error(result.error); return result.value; };
const errorMessage = (error: unknown) => error instanceof Error ? error.message : t('操作失败，请重试');
const historyDragType = 'application/x-easyshot-history-id';
const libraryKey = (entry: MediaHistoryEntry) => `${entry.kind}:${entry.item.id}`;
const isImageDrag = (transfer: DataTransfer) => transfer.types.includes('Files') || transfer.types.includes(historyDragType);
type TextEditSession = { annotation: Annotation; existing: boolean; value: string; composing: boolean };
type EditorMode = 'annotate' | 'mockup' | 'preview';

export default function App() {
  // Subscribing here re-renders this window's whole tree when the language changes.
  useLocale();
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [recordingHistory, setRecordingHistory] = useState<RecordingClip[]>([]);
  const [historyFilter, setHistoryFilter] = useState<'all' | MediaHistoryEntry['kind']>('all');
  const [libraryView, setLibraryView] = useState<'icons' | 'list'>('icons');
  const [librarySort, setLibrarySort] = useState<HistorySort>('newest');
  const [libraryGrouping, setLibraryGrouping] = useState<HistoryGrouping>('none');
  const [librarySpan, setLibrarySpan] = useState<HistorySpan>('all');
  const [libraryQuery, setLibraryQuery] = useState('');
  const [librarySearchOpen, setLibrarySearchOpen] = useState(false);
  const [librarySelected, setLibrarySelected] = useState<string>();
  // The checkbox column: what the user has ticked, in the order they ticked it. Dragging any ticked
  // card sends all of them, the way the file manager does.
  const [libraryChecked, setLibraryChecked] = useState<string[]>([]);
  const [libraryBox, setLibraryBox] = useState<{ left: number; top: number; width: number; height: number }>();
  const libraryBoxStart = useRef<{ x: number; y: number; held: string[] } | undefined>(undefined);
  const libraryAnchor = useRef(-1);
  const libraryRef = useRef<HTMLDivElement>(null);
  const librarySearchRef = useRef<HTMLInputElement>(null);
  const librarySearchButtonRef = useRef<HTMLButtonElement>(null);
  const libraryFocusRequest = useRef<'entry' | 'search' | undefined>(undefined);
  const [appPreferences, setAppPreferences] = useState<AppPreferences>(defaultAppPreferences);
  const preferencesRef = useRef(appPreferences);
  preferencesRef.current = appPreferences;
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [recordingHistoryLoaded, setRecordingHistoryLoaded] = useState(false);
  const [historyReadError, setHistoryReadError] = useState<string>();
  const [recordingHistoryError, setRecordingHistoryError] = useState<string>();
  const [interruptedRecordings, setInterruptedRecordings] = useState(0);
  const [pendingRecordingDeletions, setPendingRecordingDeletions] = useState(0);
  const historyRead = useRef(0);
  const recordingHistoryRead = useRef(0);
  const allHistory = useMemo(() => mediaHistory(history, recordingHistory), [history, recordingHistory]);
  const visibleHistory = sortHistory(browseHistory(allHistory, { kind: historyFilter, span: librarySpan, query: libraryQuery }, Date.now()), librarySort);
  const libraryGroups = groupHistory(visibleHistory, libraryGrouping);
  const libraryFirst = libraryGroups[0]?.entries[0];
  const libraryTabKey = visibleHistory.some(entry => `${entry.kind}:${entry.item.id}` === librarySelected) ? librarySelected : libraryFirst ? `${libraryFirst.kind}:${libraryFirst.item.id}` : undefined;
  const libraryFiltered = historyFilter !== 'all' || librarySpan !== 'all' || Boolean(libraryQuery.trim());
  const librarySpanLabel = librarySpan === '24h' ? t('最近 24 小时') : librarySpan === '7d' ? t('最近 7 天') : t('最近 30 天');
  const libraryCheckedEntries = visibleHistory.filter(entry => libraryChecked.includes(libraryKey(entry)));
  const libraryCheckedImages = libraryCheckedEntries.filter(entry => entry.kind === 'image');
  // A new filter rewrites the list under the ticks, so the ticks go with it.
  useEffect(() => { setLibraryChecked([]); libraryAnchor.current = -1; }, [historyFilter, librarySpan, libraryQuery]);
  function clearLibraryFilters() {
    libraryFocusRequest.current = 'entry';
    setHistoryFilter('all'); setLibrarySpan('all'); setLibraryQuery('');
  }
  function closeLibrarySearch() {
    libraryFocusRequest.current = 'search';
    setLibraryQuery(''); setLibrarySearchOpen(false);
  }
  function libraryKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && libraryChecked.length) { event.preventDefault(); clearLibraryChecked(); return; }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'a'
      && !(event.target instanceof HTMLInputElement && event.target.type !== 'checkbox') && visibleHistory.length) {
      event.preventDefault();
      setLibraryChecked(visibleHistory.map(libraryKey));
      libraryAnchor.current = 0;
      return;
    }
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || !(event.target instanceof HTMLElement)) return;
    // A focused checkbox arrows through the grid too: its own card's open button is the landmark.
    const current = event.target.closest<HTMLButtonElement>('.library-open')
      ?? event.target.closest('.library-card')?.querySelector<HTMLButtonElement>('.library-open');
    if (!current || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const buttons = Array.from(libraryRef.current?.querySelectorAll<HTMLButtonElement>('.library-open') ?? []);
    const index = buttons.indexOf(current);
    if (index < 0) return;
    const grid = current.closest('.library-grid');
    const columns = grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 1;
    const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
    const step = vertical ? columns : 1;
    const destination = index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -step : step);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : vertical && (destination < 0 || destination >= buttons.length) ? index : Math.max(0, Math.min(buttons.length - 1, destination));
    event.preventDefault(); event.stopPropagation();
    buttons[next]?.focus({ preventScroll: true });
    buttons[next]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function clearLibraryChecked() { setLibraryChecked([]); libraryAnchor.current = -1; }
  // Shift extends from the last ticked card; a plain tick just flips this one.
  function toggleLibraryEntry(key: string, extend: boolean) {
    const keys = visibleHistory.map(libraryKey);
    const index = keys.indexOf(key);
    if (extend && libraryAnchor.current >= 0 && index >= 0) {
      setLibraryChecked(current => selectRange(current, keys, libraryAnchor.current, index));
      return;
    }
    setLibraryChecked(current => toggleCard(current, key));
    libraryAnchor.current = index;
  }
  function libraryBoxDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest('.library-card, button, input, select, summary, a, label')) return;
    libraryBoxStart.current = {
      x: event.clientX, y: event.clientY,
      held: event.metaKey || event.ctrlKey || event.shiftKey ? libraryChecked : [],
    };
  }
  // The sweep lives in viewport coordinates so scrolling mid-drag cannot shift the rectangle away
  // from the pointer; `libraryBox` is what draws it.
  function libraryBoxMove(event: ReactPointerEvent<HTMLDivElement>) {
    const start = libraryBoxStart.current;
    if (!start) return;
    if (!libraryBox && Math.abs(event.clientX - start.x) < 5 && Math.abs(event.clientY - start.y) < 5) return;
    event.preventDefault();
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
    const box = marqueeBox(start, { x: event.clientX, y: event.clientY });
    setLibraryBox({ left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top });
    const cards = Array.from(libraryRef.current?.querySelectorAll<HTMLElement>('.library-card[data-entry-key]') ?? [])
      .map(node => {
        const rect = node.getBoundingClientRect();
        return { id: node.dataset.entryKey ?? '', left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
      });
    setLibraryChecked(cardsInBox(box, cards, start.held));
    libraryAnchor.current = -1;
  }
  function libraryBoxUp(event: ReactPointerEvent<HTMLDivElement>) {
    const sweeping = Boolean(libraryBoxStart.current);
    libraryBoxStart.current = undefined;
    if (!sweeping) return;
    setLibraryBox(undefined);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  // Ticked cards drag out as real files, so a chat input or a folder takes the whole run at once.
  function dragLibraryEntries(event: ReactDragEvent<HTMLElement>, entries: readonly MediaHistoryEntry[]) {
    // Electron starts a native drag session from the main process. Chromium must not start its own
    // HTML5 drag for the same gesture: on macOS two sessions fight over the mouse and the renderer's
    // drag loop can stay nested forever, which looks exactly like a frozen app.
    event.preventDefault();
    const images = entries.filter(entry => entry.kind === 'image');
    if (!images.length || busy) return;
    try {
      event.dataTransfer.effectAllowed = 'copy';
      window.easyshot.startHistoryDrag(images.map(entry => ({ id: entry.item.id, name: entry.item.name })));
    } catch (error) {
      setNotice({ type: 'error', text: errorMessage(error) });
    }
  }
  async function removeLibraryChecked() {
    const entries = libraryCheckedEntries;
    if (!entries.length) return;
    if (!window.confirm(t('删除选中的 {count} 项？截图会移入系统废纸篓，录屏文件会被删除。', { count: entries.length }))) return;
    await run(async () => {
      const removed = unwrap(await window.easyshot.removeHistoryItems(entries.map(entry => ({ kind: entry.kind, id: entry.item.id }))));
      clearLibraryChecked();
      await Promise.all([refreshHistory(), refreshRecordingHistory()]);
      libraryFocusRequest.current = 'entry';
      setNotice({ type: 'success', text: t('已删除 {count} 项', { count: removed }) });
    });
  }
  // The editor hides the sidebar, so Add images carries the image history it used to lend to the canvas.
  const historyImages = useMemo(() => allHistory.flatMap(entry => entry.kind === 'image' ? [entry.item] : []), [allHistory]);
  const historyReady = (historyFilter === 'recording' || (historyLoaded && !historyReadError))
    && (historyFilter === 'image' || (recordingHistoryLoaded && !recordingHistoryError));
  const historyTotalKnown = historyLoaded && recordingHistoryLoaded && !historyReadError && !recordingHistoryError;
  const [capture, setCapture] = useState<Capture | null>(null);
  const [timeline, setTimeline] = useState<Timeline<EditorDocument> | null>(null);
  const [exported, setExported] = useState<EditorDocument | null>(null);
  const [imageExport, setImageExport] = useState<ImageExportOptions>({ format: 'png' });
  const [exportAttempt, setExportAttempt] = useState(0);
  const [tool, setTool] = useState<Tool>('arrow');
  const [color, setColor] = useState(colors[0].value);
  const [stroke, setStroke] = useState(6);
  const [textStyle, setTextStyle] = useState<TextStyle>();
  const [textVisual, setTextVisual] = useState<TextVisual>('plain');
  const [freehandSmoothing, setFreehandSmoothing] = useState(false);
  const [shapeFilled, setShapeFilled] = useState(false);
  const [cornerRadius, setCornerRadius] = useState(0);
  const [lineStyle, setLineStyle] = useState<LineStyle>('solid');
  const [arrowStyle, setNewArrowStyle] = useState<ArrowStyle>('solid');
  const [textEdit, setTextEdit] = useState<TextEditSession>();
  const [counterSize, setCounterSize] = useState(40);
  const [counterColor, setCounterColor] = useState('#f0907a');
  const [highlightColor, setHighlightColor] = useState('#ffe066');
  const [highlightOpacity, setHighlightOpacity] = useState(35);
  const [redactionMode, setRedactionMode] = useState<RedactionMode>('opaque');
  const [redactionStrength, setRedactionStrength] = useState(12);
  const [draft, setDraft] = useState<Annotation>();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [hoveredAnnotation, setHoveredAnnotation] = useState(false);
  const [nodeIndex, setNodeIndex] = useState(0);
  const [moveDraft, setMoveDraft] = useState<Annotation[]>();
  const [layoutMode, setLayoutMode] = useState(false);
  const [draggingImages, setDraggingImages] = useState(false);
  const [appendingImages, setAppendingImages] = useState(false);
  const [replacingImage, setReplacingImage] = useState(false);
  const [replaceDropReady, setReplaceDropReady] = useState(false);
  const [selectedImageId, setSelectedImageId] = useState<string>();
  const [alignment, setAlignment] = useState<Partial<Point>>({});
  const [imageDraft, setImageDraft] = useState<EditorDocument>();
  const [layerAssets, setLayerAssets] = useState<ReadonlyMap<string, HTMLImageElement>>(new Map());
  const [selection, setSelection] = useState<Rect>();
  const [cropInputs, setCropInputs] = useState({ x: 0, y: 0, width: 1, height: 1 });
  const [cropAspect, setCropAspect] = useState<CropAspect>('free');
  const [cropSnap, setCropSnap] = useState(false);
  const [cropError, setCropError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'error' | 'success'; text: string }>();
  const [picker, setPicker] = useState(false);
  const [manualScale, setManualScale] = useState<number>();
  useEffect(() => setManualScale(undefined), [capture?.id]);
  const [editorMode, setEditorMode] = useState<EditorMode>('annotate');
  // A whiteboard is a capture whose page is blank; the flag only drives the empty-page hint, which has
  // to disappear the moment the first mark lands and must never appear on a photograph of white paper.
  const [blankCanvas, setBlankCanvas] = useState(false);
  const [captureOptions, setCaptureOptions] = useState<CaptureOptions>({ delaySeconds: 0, aspect: 'free', snapWindows: false });
  const [capturePreferencesReady, setCapturePreferencesReady] = useState(false);
  const [historyWarning, setHistoryWarning] = useState<string>();
  const [repeatAvailable, setRepeatAvailable] = useState(false);
  const [feature, setFeature] = useState<'codes' | 'recording' | 'scroll'>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');
  const [quickRestoreCount, setQuickRestoreCount] = useState(0);
  const [recordingRequest, setRecordingRequest] = useState<{ clip: RecordingClip; token: string }>();
  const [recordRequest, setRecordRequest] = useState<string>();
  const [quickRecording, setQuickRecording] = useState<{ mode: RecordingTargetMode; target?: import('./shared/model').RecordingTarget; token: string }>();
  const [codesPng, setCodesPng] = useState('');
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [bgPanelOpen, setBgPanelOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; annotationId: string } | null>(null);
  const [sources, setSources] = useState<CaptureSource[]>([]);
  const [sourceState, setSourceState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [sourceError, setSourceError] = useState('');
  const [sourceQuery, setSourceQuery] = useState('');
  const [sourceSelected, setSourceSelected] = useState<string>();
  const sourceSearchRef = useRef<HTMLInputElement>(null);
  const sourceGroups = (['screen', 'window'] as const).map(kind => ({ kind, entries: sources.filter(source => source.kind === kind && source.name.toLocaleLowerCase().includes(sourceQuery.trim().toLocaleLowerCase())) }));
  const visibleSources = sourceGroups.flatMap(group => group.entries);
  const sourceTabId = visibleSources.some(source => source.id === sourceSelected) ? sourceSelected : visibleSources[0]?.id;
  const [image, setImage] = useState<HTMLImageElement>();
  const [backgroundImage, setBackgroundImage] = useState<HTMLImageElement>();
  const [view, setView] = useState({ width: 800, height: 600 });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textInputRef = useRef<HTMLTextAreaElement>(null);
  const textEditRef = useRef<TextEditSession | undefined>(undefined);
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const stageRef = useRef<HTMLDivElement>(null);
  const panRef = useRef<{ pointerId: number; x: number; y: number; scrollLeft: number; scrollTop: number } | null>(null);
  const imageDragDepth = useRef(0);
  const appendDragDepth = useRef(0);
  const replaceDragDepth = useRef(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const sourceRequest = useRef(0);
  // `bounds` is the canvas box at pointerdown, kept for the whole gesture: the style strip changes height
  // when a pointerdown selects an annotation, which would otherwise move the canvas under the drag.
  const dragRef = useRef<{ start: Point; current: Point; bounds: DOMRect; points?: Point[]; smoothing?: boolean; pixelSeed?: number; annotation?: Annotation; node?: number; handle?: ResizeHandle; rotating?: boolean; group?: { annotations: Annotation[]; ids: string[] }; image?: { id: string; action: 'move' | 'scale' | 'rotate'; corner?: string; document: EditorDocument } } | null>(null);
  const document = timeline?.present;
  const selectedImage = (imageDraft ?? document)?.imageLayers?.find(layer => layer.id === selectedImageId);
  const imageAssetsReady = Boolean(document?.imageLayers?.every(layer => layerAssets.get(layer.id)?.src === layer.source));
  const selectedId = selectedIds.length === 1 ? selectedIds[0] : undefined;
  const selectedAnnotation = document?.annotations.find(a => a.id === selectedId);
  const flipOrientation = document?.flip?.horizontal !== document?.flip?.vertical ? -1 : 1;
  const newTextStyle = textStyle ?? { color, fontSize: Math.max(annotationFontSize(stroke), 36) };
  const drawingColor = tool === 'text' ? newTextStyle.color : color;
  const pathAnnotation = moveDraft?.find(a => a.id === selectedId) ?? selectedAnnotation;
  const pathNodes = pathAnnotation && (pathAnnotation.type === 'freehand' || pathAnnotation.type === 'arrow' || pathAnnotation.type === 'line') ? annotationNodes(pathAnnotation) : [];
  const selectedNode = Math.min(nodeIndex, Math.max(0, pathNodes.length - 1));
  useEffect(() => setNodeIndex(0), [selectedId]);
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [contextMenu]);
  const dirty = Boolean(document && (document !== exported || textEdit && (textEdit.existing ? textEdit.value !== textEdit.annotation.text : textEdit.value.trim())));
  const exportLabel = imageExport.format === 'jpeg' ? 'JPEG' : 'PNG';

  useEffect(() => {
    setImageExport(value => {
      if (value.width === undefined && value.height === undefined) return value;
      const { width: _width, height: _height, ...settings } = value; return settings;
    });
  }, [document?.crop.width, document?.crop.height, document?.frame?.padding, document?.frame?.layout?.aspect]);

  async function refreshHistory() {
    const request = ++historyRead.current;
    try {
      const items = unwrap(await window.easyshot.history());
      if (request !== historyRead.current) return;
      setHistory(items); setHistoryLoaded(true); setHistoryReadError(undefined);
    } catch (error) {
      if (request !== historyRead.current) return;
      setHistoryReadError(errorMessage(error)); throw error;
    }
  }
  async function refreshRecordingHistory() {
    const request = ++recordingHistoryRead.current;
    try {
      const [list, interrupted, pending] = await Promise.all([window.easyshot.recordings(), window.easyshot.interruptedRecordings(), window.easyshot.pendingRecordingDeletions()]);
      const items = unwrap(list);
      if (request !== recordingHistoryRead.current) return;
      setInterruptedRecordings(unwrap(interrupted)); setPendingRecordingDeletions(unwrap(pending));
      setRecordingHistory(items); setRecordingHistoryLoaded(true); setRecordingHistoryError(undefined);
    } catch (error) {
      if (request === recordingHistoryRead.current) setRecordingHistoryError(errorMessage(error));
    }
  }
  async function retryHistory() {
    await run(async () => {
      const [preferences, status] = await Promise.all([window.easyshot.capturePreferences(), window.easyshot.historyStatus()]);
      const options = unwrap(preferences), maintenance = unwrap(status);
      await refreshHistory();
      setCaptureOptions(options.capture); setCapturePreferencesReady(true); setHistoryWarning(maintenance.warning);
    });
  }

  useEffect(() => {
    refreshHistory().catch(error => setNotice({ type: 'error', text: errorMessage(error) }));
    window.easyshot.capturePreferences().then(result => { setCaptureOptions(unwrap(result).capture); setCapturePreferencesReady(true); }).catch(error => setHistoryWarning(errorMessage(error)));
    window.easyshot.historyStatus().then(result => setHistoryWarning(unwrap(result).warning)).catch(error => setHistoryWarning(errorMessage(error)));
    window.easyshot.hasRepeatRegion().then(result => setRepeatAvailable(unwrap(result))).catch(error => setNotice({ type: 'error', text: errorMessage(error) }));
    void warmRecordingEncoder();
  }, []);
  useEffect(() => window.easyshot.onHistoryChanged(warning => {
    setHistoryWarning(warning);
    refreshHistory().catch(error => setHistoryWarning(errorMessage(error)));
  }), []);
  useEffect(() => {
    const off = window.easyshot.onRecordingsChanged(() => { void refreshRecordingHistory(); });
    void refreshRecordingHistory();
    return () => { off(); recordingHistoryRead.current++; };
  }, []);
  useEffect(() => {
    let changed = false, active = true;
    const off = window.easyshot.onQuickAccessRestoreChanged(count => { changed = true; setQuickRestoreCount(count); });
    window.easyshot.quickAccessRestoreCount().then(result => { const count = unwrap(result); if (active && !changed) setQuickRestoreCount(count); }).catch(error => setNotice({ type: 'error', text: errorMessage(error) }));
    return () => { active = false; off(); };
  }, []);

  useEffect(() => {
    let active = true;
    const apply = (value: AppPreferences, initial: boolean) => {
      if (!active) return;
      setAppPreferences(value);
      setHistoryFilter(value.historyDisplay.filter);
      setImageExport(current => ({ ...current, format: value.details.format, quality: value.details.quality }));
      if (!initial && timelineRef.current) return;
      const defaults = value.annotation;
      setTool(defaults.tool); setColor(defaults.color); setStroke(defaults.stroke);
      setNewArrowStyle(defaults.arrowStyle); setTextVisual(defaults.textVisual); setShapeFilled(defaults.shapeFilled);
      setHighlightColor(defaults.highlightColor); setHighlightOpacity(defaults.highlightOpacity);
      setRedactionMode(defaults.redactionMode); setRedactionStrength(defaults.redactionStrength);
    };
    window.easyshot.appPreferences().then(result => apply(unwrap(result), true))
      .catch(error => setNotice({ type: 'error', text: errorMessage(error) }));
    const off = window.easyshot.onAppPreferencesChanged(value => apply(value, false));
    return () => { active = false; off(); };
  }, []);

  useEffect(() => {
    if (!document) return;
    let active = true;
    setImage(undefined);
    const background = document.frame?.background === 'image' ? document.frame.image : undefined;
    Promise.all([loadImage(document.source), background ? loadImage(background.source) : Promise.resolve(undefined)]).then(([value, backdrop]) => {
      if (backdrop && (backdrop.naturalWidth !== background?.width || backdrop.naturalHeight !== background?.height)) throw new Error(t('背景 PNG 尺寸与声明不一致'));
      if (active) { setImage(value); setBackgroundImage(backdrop); }
    })
      .catch(error => { if (active) setNotice({ type: 'error', text: t('图片加载失败：{error}', { error: errorMessage(error) }) }); });
    return () => { active = false; };
  }, [document?.source, document?.frame?.background, document?.frame?.image?.source]);

  useEffect(() => {
    if (!document?.imageLayers) { setLayoutMode(false); setSelectedImageId(undefined); setLayerAssets(new Map()); return; }
    setSelectedImageId(id => document.imageLayers!.some(layer => layer.id === id) ? id : undefined);
    if (document.imageLayers.every(layer => layerAssets.get(layer.id)?.src === layer.source)) return;
    let active = true;
    loadImageLayerAssets(document).then(assets => { if (active) setLayerAssets(assets); })
      .catch(error => { if (active) setNotice({ type: 'error', text: errorMessage(error) }); });
    return () => { active = false; };
  }, [document?.imageLayers]);

  useEffect(() => {
    if (canvasRef.current && image && document) {
      if (document.frame?.background === 'image' && backgroundImage?.src !== document.frame.image?.source) return;
      try {
        let preview = imageDraft ?? (moveDraft ? { ...document, annotations: moveDraft } : document);
        if (textEdit) {
          const edited = { ...textEdit.annotation, text: textEdit.value };
          preview = { ...preview, annotations: textEdit.existing
            ? preview.annotations.flatMap(a => a.id === edited.id ? textEdit.value.trim() ? [edited] : [] : [a])
            : textEdit.value.trim() ? [...preview.annotations, edited] : preview.annotations };
        }
        renderDocument(canvasRef.current, image, preview, draft, backgroundImage, imageDraft ? layerAssets : undefined, editorMode !== 'annotate');
      }
      catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
    }
  }, [image, backgroundImage, document, draft, moveDraft, imageDraft, layerAssets, textEdit, editorMode]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(([entry]) => {
      setView({ width: Math.max(100, entry.borderBoxSize[0].inlineSize - 88), height: Math.max(100, entry.borderBoxSize[0].blockSize - 88) });
    });
    observer.observe(stage, { box: 'border-box' });
    return () => observer.disconnect();
  }, [Boolean(document)]);

  useEffect(() => {
    if (document) {
      updateCropInputs({ ...document.crop, x: 0, y: 0 }, cropAspect, true);
      setSelection(undefined);
      setDraft(undefined);
      setMoveDraft(undefined);
      setImageDraft(undefined);
      dragRef.current = null;
      setSelectedIds(ids => ids.filter(id => document.annotations.some(a => a.id === id)));
    }
  }, [document]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  useEffect(() => {
    if (picker && !dialogRef.current?.open) dialogRef.current?.showModal();
    if (!picker && dialogRef.current?.open) dialogRef.current?.close();
  }, [picker]);

  function canReplace() { return !dirty || window.confirm(t('放弃未导出的修改？请先保存项目或导出 PNG；本地截图历史只保留原图。')); }
  function openSettings(tab: SettingsTab = 'general') { setSettingsTab(tab); setSettingsOpen(true); }
  function closeEditor(force = false) {
    if (!force && !canReplace()) return;
    cancelTextEdit();
    setCapture(null); setTimeline(null); setExported(null);
    setSelectedIds([]); setSelection(undefined); setDraft(undefined); setMoveDraft(undefined); setImageDraft(undefined);
    setLayoutMode(false); setSelectedImageId(undefined); setBgPanelOpen(false); setContextMenu(null); setNotice(undefined); setEditorMode('annotate');
    setBlankCanvas(false);
    setReplacingImage(false); setReplaceDropReady(false);
  }
  function prepareCapture() {
    if (!canReplace()) return false;
    // Accepting "discard" ends the draft now, even if capture is cancelled or
    // afterCapture.openEditor is off and no new document will replace it.
    if (dirty) closeEditor(true);
    return true;
  }
  function openImage(value: Capture, blank = false) {
    cancelTextEdit();
    const defaults = preferencesRef.current;
    const doc: EditorDocument = { source: value.dataUrl, width: value.width, height: value.height, crop: { x: 0, y: 0, width: value.width, height: value.height }, annotations: [] };
    setCapture(value); setTimeline(createTimeline(doc)); setExported(doc); setBlankCanvas(blank);
    setImageExport({ format: defaults.details.format, quality: defaults.details.quality }); setExportAttempt(0);
    setTool(defaults.annotation.tool); setShapeFilled(defaults.annotation.shapeFilled); setCornerRadius(0); setLineStyle('solid'); setLayoutMode(false); setSelectedImageId(undefined); setSelectedIds([]); setEditorMode('annotate'); setReplacingImage(false); setReplaceDropReady(false); setNotice(value.quickAccessError ? { type: 'error', text: value.quickAccessError } : undefined);
  }
  // Describes what the capture pipeline already did (copy, auto-save, floating panel) without re-stating the editor it just opened.
  function presentCapture(value: Capture) {
    const openEditor = preferencesRef.current.afterCapture.openEditor;
    if (openEditor) {
      openImage(value);
      // Desktop capture does not reveal the old editor before acquiring pixels.
      void window.easyshot.revealMainWindow();
    }
    const details = [
      !openEditor && value.quickAccess ? t('截图已放入快捷浮窗，可在浮窗里编辑、复制或保存。') : '',
      !openEditor && !value.quickAccess ? t('截图已保存到历史，可稍后在左侧打开。') : '',
      value.autoCopied ? t('已复制到剪贴板') : '',
      value.autoSaved ? t('已自动保存：{path}', { path: value.autoSaved }) : '',
    ].filter(Boolean).join('；');
    const errors = [value.quickAccessError, value.actionWarning].filter(Boolean).join('；');
    if (errors) setNotice({ type: 'error', text: errors });
    else if (details) setNotice({ type: 'success', text: details });
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setNotice(undefined);
    try { await action(); } catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
    finally { setBusy(false); }
  }
  async function importImage() {
    if (!canReplace()) return;
    await run(async () => {
      const value = unwrap(await window.easyshot.importImage());
      if (value) { openImage(value); await refreshHistory(); }
    });
  }
  // Replacing starts on the canvas itself: the drop zone waits for a file, and only the chosen image
  // touches the document, so cancelling leaves the current picture and its annotations untouched.
  function beginImageReplace() {
    if (busy || dragRef.current) return;
    cancelDrag(); cancelTextEdit();
    setSelectedIds([]); setSelection(undefined); setDraft(undefined); setMoveDraft(undefined);
    setReplacingImage(true); setReplaceDropReady(false);
  }
  function applyReplacement(imported: Capture) {
    const current = finishTextEdit(), currentTimeline = timelineRef.current;
    if (!current || !currentTimeline) throw new Error(t('请先打开需要编辑的图片'));
    const next: EditorDocument = { ...current, source: imported.dataUrl, width: imported.width, height: imported.height, crop: { x: 0, y: 0, width: imported.width, height: imported.height } };
    cancelDrag(); setSelectedIds([]); setSelection(undefined); setDraft(undefined); setMoveDraft(undefined);
    setTimeline(commit(currentTimeline, next));
    setCapture(imported);
    setReplacingImage(false); setReplaceDropReady(false);
    setNotice({ type: 'success', text: t('已替换画布图片，标注保留') });
  }
  async function pickReplacement() {
    if (busy) return;
    await run(async () => {
      const imported = unwrap(await window.easyshot.replaceImage());
      if (imported) applyReplacement(imported);
    });
  }
  function dropReplacement(event: ReactDragEvent<HTMLElement>) {
    event.preventDefault(); event.stopPropagation();
    replaceDragDepth.current = 0; setReplaceDropReady(false);
    const file = Array.from(event.dataTransfer.files).find(item => ['image/png', 'image/jpeg', 'image/webp'].includes(item.type));
    if (!file) { setNotice({ type: 'error', text: t('替换图片仅支持 PNG、JPEG 和 WebP 文件') }); return; }
    void run(async () => {
      const imported = await readStackImage(file);
      applyReplacement({ id: crypto.randomUUID(), name: file.name.slice(0, 300), createdAt: new Date().toISOString(), width: imported.width, height: imported.height, dataUrl: imported.source });
    });
  }
  async function openProject() {
    if (!canReplace()) return;
    await run(async () => {
      const project = unwrap(await window.easyshot.openProject());
      if (!project) return;
      const doc = project.document;
      cancelTextEdit();
      setCapture({ id: crypto.randomUUID(), name: project.name, createdAt: new Date().toISOString(), width: doc.width, height: doc.height, dataUrl: doc.source });
      setTimeline(createTimeline(doc)); setExported(doc); setTool(doc.imageStack || doc.imageLayers ? 'select' : preferencesRef.current.annotation.tool); setCornerRadius(0); setLineStyle('solid'); setLayoutMode(false); setSelectedImageId(undefined); setSelectedIds([]); setEditorMode('annotate'); setReplacingImage(false); setReplaceDropReady(false); setBlankCanvas(false);
      setImageExport({ format: preferencesRef.current.details.format, quality: preferencesRef.current.details.quality }); setExportAttempt(0);
      setNotice({ type: 'success', text: t('已打开可编辑项目。项目保留原图，不自动加入截图历史；对外分享请导出 PNG。') });
    });
  }
  async function saveProject() {
    await run(async () => {
      const current = finishTextEdit();
      if (!current) return;
      const version = projectVersion(current);
      const path = unwrap(await window.easyshot.saveProject({ format: 'easyshot', version, name: capture?.name ?? t('截图项目'), document: current }));
      if (path) { setExported(current); setNotice({ type: 'success', text: t('已保存项目：{path}。项目保留原图，不适合直接对外分享。', { path }) }); }
    });
  }
  async function appendImages(files?: File[] | { historyId: string }, position?: Point) {
    if (!timelineRef.current || busy || dragRef.current) return;
    await run(async () => {
      const current = finishTextEdit(), currentTimeline = timelineRef.current;
      if (!current || !currentTimeline) throw new Error(t('请先打开需要编辑的图片'));
      let next = current, selected: string | undefined, placement = position;
      if (Array.isArray(files)) {
        if (!files.length || files.length + (current.imageLayers?.length ?? current.imageStack?.length ?? 1) > 20) throw new Error(t('最多拼接 20 张图片，请拖入本地图片文件'));
        if (files.reduce((bytes, file) => bytes + file.size, 0) > 100 * 1024 * 1024) throw new Error(t('单次追加图片总计最多 100 MB'));
        if (position) next = await prepareImageLayout(current);
        for (const file of files) {
          const imported = await readStackImage(file);
          const item = { id: crypto.randomUUID(), name: file.name.slice(0, 300), width: imported.width, height: imported.height };
          next = next.imageLayers ? await appendImageToLayout(next, item, imported.source, placement, measureText) : await composeImageStack(next, { source: imported.source, append: item });
          selected = item.id;
          if (placement) {
            const layer = next.imageLayers!.find(layer => layer.id === item.id)!;
            placement = { x: layer.x, y: layer.y + layer.height };
          }
        }
      } else {
        const imported = files ? unwrap(await window.easyshot.openCapture(files.historyId)) : unwrap(await window.easyshot.importImage());
        if (!imported) return;
        if (position) next = await prepareImageLayout(current);
        const item = { id: crypto.randomUUID(), name: imported.name.slice(0, 300), width: imported.width, height: imported.height };
        next = next.imageLayers ? await appendImageToLayout(next, item, imported.dataUrl, position, measureText) : await composeImageStack(next, { source: imported.dataUrl, append: item });
        selected = item.id;
      }
      const assets = next.imageLayers ? await loadImageLayerAssets(next) : undefined;
      cancelDrag(); setSelectedIds([]);
      setTimeline(commit(currentTimeline, next));
      setManualScale(undefined);
      if (next.imageStack) setTool('select');
      if (assets) { setLayerAssets(assets); setSelectedImageId(selected); setLayoutMode(true); }
      setNotice({ type: 'success', text: position ? t('已放入画布，可直接拖动、缩放和旋转；原有标注仍可编辑。') : t('已追加到下方，原尺寸左对齐；标注仍可编辑。画布已恢复完整范围，可重新裁剪。') });
    });
  }
  function dropImages(event: ReactDragEvent<HTMLElement>, atRelease: boolean) {
    event.preventDefault(); imageDragDepth.current = 0; appendDragDepth.current = 0; setDraggingImages(false); setAppendingImages(false);
    const position = atRelease ? imageLayoutPoint(event) : undefined;
    if (position === null) { setNotice({ type: 'error', text: t('图片画布尚未就绪，请稍后重试') }); return; }
    const images = event.dataTransfer.types.includes(historyDragType)
      ? { historyId: event.dataTransfer.getData(historyDragType) } : Array.from(event.dataTransfer.files);
    void appendImages(images, position);
  }
  function addHistoryImage(id: string) {
    const bounds = stageRef.current?.getBoundingClientRect();
    const position = bounds ? imageLayoutPoint({ clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2 }) : null;
    if (!position) { setNotice({ type: 'error', text: t('请先打开需要编辑的图片') }); return; }
    void appendImages({ historyId: id }, position);
  }
  async function moveStackImage(id: string, direction: -1 | 1) {
    if (!document || !timeline || busy || dragRef.current) return;
    await run(async () => {
      const next = await composeImageStack(document, { id, direction });
      if (next !== document) { cancelDrag(); setTimeline(commit(timeline, next)); }
    });
  }
  async function toggleImageLayout(imageId?: string) {
    if (!document || !timeline || busy || !image) return;
    if (layoutMode) { cancelDrag(); setLayoutMode(false); return; }
    await run(async () => {
      const prepared = await prepareImageLayout(document);
      const assets = prepared === document && imageAssetsReady ? layerAssets : await loadImageLayerAssets(prepared);
      const next = prepared === document ? document : composeImageLayout(prepared, assets);
      cancelDrag(); setSelectedIds([]); setLayerAssets(assets);
      setSelectedImageId(imageId ?? next.imageLayers![next.imageLayers!.length - 1].id);
      if (next !== document) setTimeline(commit(timeline, next));
      setLayoutMode(true);
      setBgPanelOpen(false);
      setInspectorOpen(true);
      setNotice({ type: 'success', text: t('已进入图片布局：拖动图片、角点缩放、圆点旋转；点击绘图工具返回标注。') });
    });
  }
  function commitImageLayout(next: EditorDocument) {
    if (!document || !timeline || next === document) return;
    if (!imageAssetsReady) throw new Error(t('独立图片素材尚未就绪，请稍后重试'));
    const composed = composeImageLayout(next, layerAssets);
    if (next.width !== document.width || next.height !== document.height) setManualScale(scale);
    setTimeline(commit(timeline, composed)); setNotice(undefined);
  }
  function applyImagePose(pose: ImagePose) {
    if (!document || !selectedImageId || busy || dragRef.current) return;
    try { commitImageLayout(transformImageLayer(document, selectedImageId, pose, measureText)); }
    catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function orderImage(action: 'front' | 'back') {
    if (!document || !selectedImageId || busy || dragRef.current) return;
    try { commitImageLayout(reorderImageLayer(document, selectedImageId, action)); }
    catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function transformLayoutDrag(drag: NonNullable<typeof dragRef.current>, end: Point, shift: boolean, preview: boolean): EditorDocument {
    if (!drag.image) throw new Error(t('没有可调整的图片'));
    const original = drag.image.document.imageLayers?.find(layer => layer.id === drag.image!.id);
    if (!original) throw new Error(t('未找到拖动的图片'));
    const center = { x: original.x + original.width * original.scale / 2, y: original.y + original.height * original.scale / 2 };
    let pose: ImagePose;
    if (drag.image.action === 'move') {
      const dx = end.x - drag.start.x, dy = end.y - drag.start.y;
      if (!dx && !dy) {
        if (preview) setAlignment({});
        return drag.image.document;
      }
      const moving = { ...original, x: original.x + dx, y: original.y + dy };
      const result = shift ? { pose: { x: moving.x, y: moving.y }, guides: {} }
        : snapImagePosition(drag.image.document.imageLayers!, moving, 6 / scale);
      if (preview) setAlignment(result.guides);
      pose = result.pose;
    }
    else if (drag.image.action === 'scale') {
      // Project the pointer delta onto the rotated diagonal, holding the opposite corner fixed.
      const corner = drag.image.corner ?? 'se';
      const angle = original.rotation * Math.PI / 180;
      const w = original.width * (corner.endsWith('e') ? 1 : -1);
      const h = original.height * (corner.startsWith('s') ? 1 : -1);
      const dx = w * Math.cos(angle) - h * Math.sin(angle);
      const dy = w * Math.sin(angle) + h * Math.cos(angle);
      const delta = ((end.x - drag.start.x) * dx + (end.y - drag.start.y) * dy) / (dx * dx + dy * dy);
      const scale = Math.max(0.05, Math.min(20, original.scale + delta));
      const change = (scale - original.scale) / 2;
      pose = { scale, x: original.x + (dx - original.width) * change, y: original.y + (dy - original.height) * change };
    } else {
      if (Math.hypot(end.x - center.x, end.y - center.y) < 1) return drag.image.document;
      const angle = original.rotation + (Math.atan2(end.y - center.y, end.x - center.x) - Math.atan2(drag.start.y - center.y, drag.start.x - center.x)) * 180 / Math.PI;
      pose = { rotation: shift ? Math.round(angle / 15) * 15 : Math.round(angle * 100) / 100 };
    }
    return transformImageLayer(drag.image.document, original.id, pose, measureText, preview);
  }
  function imageHandleDown(event: ReactPointerEvent<HTMLButtonElement>, action: 'scale' | 'rotate', corner?: string) {
    if (!document || !selectedImage || busy || !imageAssetsReady || event.button !== 0) return;
    const start = point(event, true);
    if (!start) return;
    event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { start, current: start, bounds: canvasBox()!, image: { id: selectedImage.id, action, corner, document } };
  }
  function imageHandleKey(event: ReactKeyboardEvent<HTMLButtonElement>, action: 'scale' | 'rotate') {
    const direction = ['ArrowRight', 'ArrowUp'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowDown'].includes(event.key) ? -1 : 0;
    if (!selectedImage || !direction || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault(); event.stopPropagation();
    if (action === 'rotate') applyImagePose({ rotation: selectedImage.rotation + direction * flipOrientation * (event.shiftKey ? 15 : 1) });
    else applyImagePose({ scale: selectedImage.scale + direction * (event.shiftKey ? 0.1 : 0.01) });
  }
  async function showSources() {
    if (busy || !prepareCapture()) return;
    setSourceQuery(''); setSourceSelected(undefined); setPicker(true);
    await refreshSources();
  }
  function closeSources() {
    sourceRequest.current++;
    setPicker(false);
  }
  async function refreshSources() {
    const request = ++sourceRequest.current;
    setSourceState('loading'); setSourceError(''); setSources([]);
    try {
      const next = unwrap(await window.easyshot.sources());
      if (request !== sourceRequest.current) return;
      setSources(next); setSourceState('ready');
    } catch (error) {
      if (request !== sourceRequest.current) return;
      setSourceState('error'); setSourceError(errorMessage(error));
    }
  }
  async function takeCapture(id: string) {
    await run(async () => {
      try {
        const value = unwrap(await window.easyshot.capture(id, capturePreferencesReady ? captureOptions : undefined));
        if (value) presentCapture(value);
        setPicker(false); await refreshHistory();
      } catch (error) {
        setSourceState('error'); setSourceError(errorMessage(error));
      }
    });
  }
  function sourceKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const current = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-testid="capture-source"]');
    if (!current) return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-testid="capture-source"]')];
    const index = buttons.indexOf(current);
    let destination: HTMLButtonElement | undefined;
    if (event.key === 'Home') destination = buttons[0];
    else if (event.key === 'End') destination = buttons.at(-1);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') destination = buttons[Math.max(0, Math.min(buttons.length - 1, index + (event.key === 'ArrowRight' ? 1 : -1)))];
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const bounds = current.getBoundingClientRect();
      destination = buttons.map(button => ({ button, bounds: button.getBoundingClientRect() }))
        .filter(candidate => event.key === 'ArrowDown' ? candidate.bounds.top > bounds.top + 1 : candidate.bounds.top < bounds.top - 1)
        .sort((first, second) => Math.abs(first.bounds.top - bounds.top) - Math.abs(second.bounds.top - bounds.top)
          || Math.abs(first.bounds.left + first.bounds.width / 2 - bounds.left - bounds.width / 2) - Math.abs(second.bounds.left + second.bounds.width / 2 - bounds.left - bounds.width / 2))[0]?.button;
    } else return;
    event.preventDefault(); event.stopPropagation();
    destination?.focus(); destination?.scrollIntoView({ block: 'nearest' });
  }
  async function openHistory(id: string) {
    if (!canReplace()) return;
    await run(async () => openImage(unwrap(await window.easyshot.openCapture(id))));
  }
  // Guard toasts describe a moment, not a state: left on screen they look like the answer to a later click.
  function guardNotice(key: Parameters<typeof t>[0]) {
    const text = t(key);
    setNotice({ type: 'error', text });
    setTimeout(() => setNotice(current => current?.text === text ? undefined : current), 6000);
  }
  function openRecording(clip: RecordingClip) {
    if (busy || picker || (feature && feature !== 'recording')) { guardNotice('请先完成当前操作，再打开录屏。'); return; }
    setRecordingRequest({ clip, token: crypto.randomUUID() }); setFeature('recording');
  }
  async function captureRegion(repeat = false, fromPicker = false) {
    if (busy || (picker && !fromPicker) || feature || (!fromPicker && !prepareCapture())) return;
    await run(async () => {
      try {
        const value = unwrap(await (repeat ? window.easyshot.repeatRegion(capturePreferencesReady ? captureOptions : undefined) : window.easyshot.captureRegion(capturePreferencesReady ? captureOptions : undefined)));
        if (value) {
          presentCapture(value);
          setRepeatAvailable(true);
          await refreshHistory();
        }
        setPicker(false);
      } catch (error) {
        if (!fromPicker) throw error;
        setSourceState('error'); setSourceError(errorMessage(error));
      }
    });
  }
  async function captureDisplay(activeWindow: boolean) {
    if (busy || picker || feature || !prepareCapture()) return;
    await run(async () => {
      const options = capturePreferencesReady ? captureOptions : undefined;
      const value = unwrap(await (activeWindow ? window.easyshot.captureActiveWindow(options) : window.easyshot.captureFullscreen(options)));
      if (value) { presentCapture(value); await refreshHistory(); }
    });
  }
  async function combineImages() {
    if (busy || picker || feature || !canReplace()) return;
    await run(async () => {
      const captures = unwrap(await window.easyshot.importImages());
      if (!captures?.length) return;
      const [first, ...rest] = captures;
      let next: EditorDocument = { source: first.dataUrl, width: first.width, height: first.height, crop: { x: 0, y: 0, width: first.width, height: first.height }, annotations: [] };
      for (const image of rest) next = await composeImageStack(next, { source: image.dataUrl, append: { id: crypto.randomUUID(), name: image.name.slice(0, 300), width: image.width, height: image.height } });
      openImage(first);
      setTimeline(createTimeline(next));
      setNotice({ type: 'success', text: t('已拼接 {count} 张图片，可在画布上继续标注', { count: captures.length }) });
    });
  }
  // The blank page is a real capture on the main-process side, so it lands in history and behaves like
  // one everywhere else. The pen is preselected because an empty whiteboard is a page waiting for a
  // stroke, not an editor waiting for a selection; the page itself is the confirmation, so no toast
  // repeats what the canvas hint already says.
  function openWhiteboard() {
    if (busy || picker || feature) { guardNotice('请先完成当前操作，再新建白板。'); return; }
    if (!canReplace()) return;
    void run(async () => {
      const value = unwrap(await window.easyshot.createWhiteboard());
      openImage(value, true);
      setTool('freehand');
      await refreshHistory();
    });
  }
  async function editVideo() {
    if (busy || picker || (feature && feature !== 'recording')) { guardNotice('请先完成当前操作，再打开录屏。'); return; }
    const imported: { clip?: RecordingClip } = {};
    await run(async () => { imported.clip = unwrap(await window.easyshot.importRecordingProject()) ?? undefined; });
    if (imported.clip) openRecording(imported.clip);
  }
  function showWorkspace(view: 'annotate' | 'history') {
    if (busy || picker || feature) { guardNotice('请先完成当前操作，再切换工作区。'); return; }
    if (!canReplace()) return;
    setSettingsOpen(false);
    closeEditor(true);
    if (view === 'history') setHistoryFilter('all');
  }
  useEffect(() => window.easyshot.onDesktopAction(action => {
    if (action.type === 'show') return;
    if (action.type === 'settings') { openSettings(); return; }
    if (action.type === 'update-settings') { openSettings('about'); return; }
    if (action.type === 'check-updates') { openSettings('about'); void window.easyshot.checkForUpdates(); return; }
    if (action.type === 'edit-recording') {
      openRecording(action.clip); return;
    }
    if (action.type === 'edit-capture') {
      if (busy || picker || feature) { guardNotice('请先完成当前操作，再编辑这张截图。'); return; }
      if (canReplace()) { openImage(action.capture); setRepeatAvailable(true); void refreshHistory(); }
      return;
    }
    if (action.type === 'record') {
      if (busy || picker || (feature && feature !== 'recording')) { guardNotice('请先完成当前操作，再开始录制。'); return; }
      if (action.mode) setQuickRecording({ mode: action.mode, target: action.target, token: crypto.randomUUID() });
      // Opening the recorder itself asks for a fresh setup; only an area capture may keep the editor behind it.
      else { setQuickRecording(undefined); setRecordRequest(crypto.randomUUID()); }
      setFeature('recording');
      return;
    }
    if (action.type === 'scroll') {
      if (busy || picker || (feature && feature !== 'scroll')) { guardNotice('请先完成当前操作，再开始滚动截图。'); return; }
      setFeature('scroll');
      return;
    }
    if (action.type === 'whiteboard') { openWhiteboard(); return; }
    if (busy || picker || feature) { guardNotice('请先完成当前操作，再使用快捷捕捉或编辑贴图。'); return; }
    if (action.type === 'region') { void captureRegion(); return; }
    if (action.type === 'repeat') { void captureRegion(true); return; }
    if (action.type === 'capture-fullscreen') { void captureDisplay(false); return; }
    if (action.type === 'capture-active-window') { void captureDisplay(true); return; }
    if (action.type === 'annotate') { showWorkspace('annotate'); return; }
    if (action.type === 'history') { showWorkspace('history'); return; }
    if (action.type === 'combine-images') { void combineImages(); return; }
    if (action.type === 'edit-video') { void editVideo(); return; }
    if (action.type === 'capture') { void showSources(); return; }
    if (action.type === 'ocr' || action.type === 'qr') { void recognizeRegion(action.type); return; }
    if (action.type === 'recognition-settings') { openSettings('recognition'); return; }
    if (action.type === 'shortcut-settings') { openSettings('shortcuts'); return; }
    if (action.type === 'history-settings') { openSettings('capture'); return; }
    if (action.type === 'quick-settings') { openSettings('floating'); return; }
    if (action.type === 'inbox-settings') { openSettings('inbox'); return; }
    if (!canReplace()) return;
    void run(async () => {
      openImage(unwrap(await window.easyshot.retainImage(action.png, t('贴图编辑副本'))));
      await refreshHistory();
    });
  }));
  async function removeHistory(item: HistoryItem) {
    if (capture?.id === item.id && !canReplace()) return;
    await run(async () => {
      unwrap(await window.easyshot.deleteCapture(item.id));
      if (capture?.id === item.id) { setCapture(null); setTimeline(null); setExported(null); }
      await refreshHistory();
      setNotice({ type: 'success', text: t('原始截图已移入系统废纸篓，可从废纸篓恢复') });
      libraryFocusRequest.current = 'entry';
    });
  }
  async function deleteCurrentImage() {
    const item = history.find(candidate => candidate.id === capture?.id);
    if (item) { await removeHistory(item); return; }
    closeEditor();
  }
  async function removeRecording(clip: RecordingClip) {
    if (!window.confirm(t('删除这段本地录制？已导出的文件不受影响。'))) return;
    await run(async () => {
      try { unwrap(await window.easyshot.deleteRecording(clip.id)); }
      finally { await refreshRecordingHistory(); }
      libraryFocusRequest.current = 'entry';
    });
  }
  async function cleanupRecordingDeletions() {
    await run(async () => {
      try { unwrap(await window.easyshot.cleanupRecordingDeletions()); }
      finally { await refreshRecordingHistory(); }
    });
  }
  function exportPng() {
    const current = finishTextEdit();
    if (!current || !image) throw new Error(t('图片尚未就绪，请稍候'));
    const output = window.document.createElement('canvas');
    renderDocument(output, image, current, undefined, backgroundImage);
    return output.toDataURL('image/png');
  }
  async function saveImage(closeAfter = false) {
    let saved = false;
    await run(async () => {
      setExportAttempt(value => value + 1);
      const current = finishTextEdit();
      if (!current || !image) throw new Error(t('图片尚未就绪，请稍候'));
      const encoded = renderImageExport(image, current, imageExport, backgroundImage);
      const path = unwrap(await window.easyshot.saveImage(encoded.dataUrl, encoded.options));
      if (path) {
        setExported(current);
        setNotice({ type: 'success', text: t('已保存 {label}：{path}', { label: exportLabel, path }) });
        saved = true;
      }
    });
    if (saved && closeAfter) closeEditor(true);
  }
  async function copyImage() {
    await run(async () => {
      unwrap(await window.easyshot.copyImage(exportPng()));
      setNotice({ type: 'success', text: t('已复制图片到系统剪贴板。需要保留修改时，请另存 PNG。') });
    });
  }
  function beginDragToApp(event: ReactDragEvent<HTMLButtonElement>) {
    // Cancel Chromium's own drag before the native one takes over; see dragLibraryEntries above.
    event.preventDefault();
    if (!image || busy || editorMode === 'preview') return;
    try {
      event.dataTransfer.effectAllowed = 'copy';
      window.easyshot.startImageDrag(exportPng());
    } catch (error) {
      setNotice({ type: 'error', text: errorMessage(error) });
    }
  }
  async function sendQuickAccess(closeAfter = false) {
    if (!capture) return;
    let sent = false;
    await run(async () => {
      const current = finishTextEdit();
      if (!current || !image) throw new Error(t('图片尚未就绪，请稍候'));
      const output = window.document.createElement('canvas');
      renderDocument(output, image, current, undefined, backgroundImage);
      unwrap(await window.easyshot.sendQuickAccess(output.toDataURL('image/png'), capture.name, capture.id));
      setExported(current);
      sent = true;
      setNotice({ type: 'success', text: t('已发送当前成图到快捷浮窗，修改已缓存。') });
    });
    if (sent && closeAfter) closeEditor(true);
  }
  async function recognizeText(kind: 'ocr' | 'qr' = 'ocr') {
    await run(async () => {
      unwrap(await window.easyshot.openRecognitionViewer(kind, exportPng()));
    });
  }
  // OCR reads the visible crop only: the frame, padding and mockup are stripped so a returned box lands
  // directly on the source pixel it came from, once the crop origin is added back.
  async function autoRedact() {
    await run(async () => {
      const current = finishTextEdit();
      if (!current || !image) throw new Error(t('图片尚未就绪，请稍候'));
      if (current.imageLayers && !imageAssetsReady) throw new Error(t('独立图片素材尚未就绪，请稍后重试'));
      const output = window.document.createElement('canvas');
      try {
        renderDocument(output, image, { ...current, annotations: [], mockup: undefined, flip: undefined,
          frame: { background: 'transparent', color: current.frame?.color ?? '#ffffff', colorEnd: current.frame?.colorEnd ?? '#087f72', padding: 0, radius: 0, shadow: 'none' } },
        undefined, undefined, current.imageLayers ? layerAssets : undefined, false);
        const languages = unwrap(await window.easyshot.recognitionPreferences()).languages;
        const result = unwrap(await window.easyshot.recognizeText(output.toDataURL('image/png'), languages, true));
        const regions = sensitiveRegions(ocrTextLines(result.text, result.lines ?? []));
        if (!regions.length) { setNotice({ type: 'success', text: t('未发现可自动打码的敏感信息。') }); return; }
        const latest = timelineRef.current;
        if (!latest) throw new Error(t('图片编辑状态尚未就绪'));
        if (latest.present.annotations.length + regions.length > 2000) throw new Error(t('最多保留 2000 个标注，请删除部分标注后重试。'));
        const covered = regions.map(region => {
          const start = { x: region.x + current.crop.x, y: region.y + current.crop.y };
          const rect = normalizeRect(start, { x: start.x + region.width, y: start.y + region.height }, latest.present.width, latest.present.height);
          return ownedAnnotation(latest.present, { ...rect, id: crypto.randomUUID(), type: 'redact', redaction: 'opaque', color: '#171717', stroke: 4 });
        });
        setTimeline(commit(latest, { ...latest.present, annotations: [...latest.present.annotations, ...covered] }));
        setSelectedIds([]);
        setNotice({ type: 'success', text: t('已自动打码 {count} 处敏感信息，可撤销。', { count: covered.length }) });
      } finally { output.width = 0; output.height = 0; }
    });
  }
  async function recognizeRegion(kind: 'ocr' | 'qr' = 'ocr') {
    await run(async () => { unwrap(await window.easyshot.captureRecognitionRegion(kind)); });
  }
  function showScroll() { if (!busy && canReplace()) setFeature('scroll'); }
  async function acceptLongCapture(value: Capture) {
    openImage(value); await refreshHistory(); setFeature(undefined);
  }
  function changeEditorMode(mode: EditorMode) {
    cancelTextEdit();
    if (mode === 'preview') {
      cancelDrag();
      setSelectedIds([]);
      setSelectedImageId(undefined);
      setLayoutMode(false);
      setInspectorOpen(false);
      setBgPanelOpen(false);
    } else if (mode === 'mockup') {
      cancelDrag();
      setTool('select');
      setSelectedIds([]);
      setLayoutMode(false);
      setInspectorOpen(true);
      setBgPanelOpen(true);
    }
    setEditorMode(mode);
  }
  async function rotateImage(clockwise: boolean) {
    await run(async () => {
      if (!document || !image) throw new Error(t('图片尚未就绪，请稍候'));
      const output = window.document.createElement('canvas');
      output.width = document.height;
      output.height = document.width;
      const context = output.getContext('2d');
      if (!context) throw new Error(t('无法创建旋转画布'));
      try {
        if (clockwise) {
          context.translate(output.width, 0);
          context.rotate(Math.PI / 2);
        } else {
          context.translate(0, output.height);
          context.rotate(-Math.PI / 2);
        }
        context.drawImage(image, 0, 0, document.width, document.height);
        const next = rotateDocumentGeometry(document, {
          source: output.toDataURL('image/png'),
          width: output.width,
          height: output.height,
        }, clockwise, measureText);
        if (!timelineRef.current) throw new Error(t('图片编辑状态尚未就绪'));
        setTimeline(commit(timelineRef.current, next));
        setSelectedIds([]);
        setSelection(undefined);
        setExportAttempt(value => value + 1);
        setNotice({ type: 'success', text: t(clockwise ? '已向右旋转 90°' : '已向左旋转 90°') });
      } finally {
        output.width = 0;
        output.height = 0;
      }
    });
  }
  function selectTool(value: Tool) {
    if (!finishInlineText()) return;
    if (editorMode === 'preview') setEditorMode('annotate');
    if (layoutMode) setNotice(undefined);
    setTool(value); setLayoutMode(false); setSelection(undefined); cancelDrag();
    if (value !== 'select') setSelectedIds([]);
  }
  function cancelDrag() {
    const cropping = tool === 'crop' && dragRef.current;
    dragRef.current = null; setDraft(undefined); setMoveDraft(undefined); setImageDraft(undefined); setHoveredAnnotation(false);
    if (cropping && document) {
      updateCropInputs({ ...document.crop, x: 0, y: 0 }, cropAspect, true);
      setSelection(undefined);
    }
  }
  function selectAnnotation(id: string, toggle = false) {
    selectTool('select');
    setSelectedIds(ids => toggle ? ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id] : [id]);
  }
  function selectAllAnnotations() {
    if (!document) return;
    selectTool('select'); setSelectedIds(document.annotations.map(a => a.id));
  }
  function replaceAnnotation(annotation: Annotation) {
    setTimeline(state => {
      if (!state) return state;
      const current = state.present.annotations.find(a => a.id === annotation.id);
      if (!current || current === annotation) return state;
      return commit(state, { ...state.present, annotations: state.present.annotations.map(a => a.id === annotation.id ? annotation : a) });
    });
  }
  function applyAnnotation(properties: AnnotationProperties) {
    // A debounced field fires on a timer, so by then another control may already have committed;
    // patching the annotation captured when the timer was set would silently revert that edit.
    const live = selectedAnnotation ? timelineRef.current?.present.annotations.find(a => a.id === selectedAnnotation.id) : undefined;
    if (!live) return;
    try { replaceAnnotation(editAnnotation(live, properties)); setNotice(undefined); }
    catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function applyArrowStyle(style: ArrowStyle) {
    if (!selectedAnnotation || !document || busy || dragRef.current) return;
    try { replaceAnnotation(setArrowStyle(selectedAnnotation, style, document.width, document.height)); setNotice(undefined); }
    catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function moveAnnotation(dx: number, dy: number) {
    if (!selectedIds.length || !document || !timeline) return;
    try {
      const delta = documentVector({ x: dx, y: dy }, document);
      const annotations = translateAnnotations(document.annotations, selectedIds, delta.x, delta.y, document.width, document.height, measureText);
      if (annotations !== document.annotations) setTimeline(commit(timeline, { ...document, annotations }));
    }
    catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function removeSelectedAnnotations() {
    if (!document || !timeline || !selectedIds.length) return;
    try {
      const annotations = deleteAnnotations(document.annotations, selectedIds);
      cancelDrag(); setTimeline(commit(timeline, { ...document, annotations })); setSelectedIds([]);
    } catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function orderAnnotation(action: AnnotationOrder) {
    if (!document || !timeline || !selectedAnnotation || busy || dragRef.current) return;
    try {
      const annotations = reorderAnnotation(document.annotations, selectedAnnotation.id, action);
      if (annotations !== document.annotations) setTimeline(commit(timeline, { ...document, annotations }));
      setNotice(undefined);
    } catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function applySize(width: number, height: number) {
    if (!selectedAnnotation || !document) return;
    try {
      replaceAnnotation(resizeAnnotation(selectedAnnotation, { ...resizeBounds(selectedAnnotation, measureText), width, height }, document.width, document.height, measureText));
      setNotice(undefined);
    } catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function applyRotation(degrees: number) {
    if (!selectedAnnotation || busy || dragRef.current) return;
    try { replaceAnnotation(rotateAnnotation(selectedAnnotation, degrees)); setNotice(undefined); }
    catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function applyGroup(degrees: number, scale: number) {
    if (!document || !timeline) return;
    try {
      const annotations = transformAnnotationGroup(document.annotations, selectedIds, { degrees, scale }, document.width, document.height, measureText);
      if (annotations !== document.annotations) setTimeline(commit(timeline, { ...document, annotations }));
      setNotice(undefined);
    } catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function applyNode(action: 'edit' | 'insert' | 'remove', target?: Point) {
    if (!selectedAnnotation || !document) return;
    try {
      const next = action === 'edit' && target ? editAnnotationNode(selectedAnnotation, selectedNode, target, document.width, document.height)
        : action === 'insert' ? insertAnnotationNode(selectedAnnotation, selectedNode, document.width, document.height)
        : removeAnnotationNode(selectedAnnotation, selectedNode, document.width, document.height);
      const count = document.annotations.reduce((sum, a) => sum + (a.id === next.id ? next.points?.length ?? 0 : a.points?.length ?? 0), 0);
      if (count > maxDrawingPoints) throw new Error(t('画笔节点合计不能超过 100000 个'));
      replaceAnnotation(next);if (action === 'insert') setNodeIndex(selectedNode + 1);
      else if (action === 'remove') setNodeIndex(Math.max(0, selectedNode - 1));
      setNotice(undefined);
    } catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function rotationKey(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (!selectedAnnotation || busy || dragRef.current || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    applyRotation((selectedAnnotation.rotation ?? 0) + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) * flipOrientation * (event.shiftKey ? 15 : 1));
  }
  function rotationDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (busy || !document || !selectedAnnotation || event.button !== 0) return;
    const start = point(event, true);
    if (!start) return;
    event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { start, current: start, bounds: canvasBox()!, annotation: selectedAnnotation, rotating: true };
  }
  function resizeKey(event: ReactKeyboardEvent<HTMLButtonElement>, handle: ResizeHandle) {
    if (!selectedAnnotation || !document || busy || picker || feature || dragRef.current || event.metaKey || event.ctrlKey || event.altKey) return;
    const offsets: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
    const delta = offsets[event.key];
    if (!delta) return;
    event.preventDefault(); event.stopPropagation();
    const bounds = resizeBounds(selectedAnnotation, measureText), step = event.shiftKey ? 10 : 1;
    try {
      const movement = documentVector(delta, document);
      const corner = rotatePoint({ x: bounds.x + (handle.endsWith('e') ? bounds.width : 0), y: bounds.y + (handle.startsWith('s') ? bounds.height : 0) }, rotationCenter(selectedAnnotation, measureText), selectedAnnotation.rotation ?? 0);
      replaceAnnotation(resizeFromHandle(selectedAnnotation, handle, { x: corner.x + movement.x * step, y: corner.y + movement.y * step }, document.width, document.height, false, measureText));
      setNotice(undefined);
    } catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function resizeDown(event: ReactPointerEvent<HTMLButtonElement>, handle: ResizeHandle) {
    if (busy || !document || !selectedAnnotation || event.button !== 0) return;
    const start = point(event, true);
    if (!start) return;
    event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { start, current: start, bounds: canvasBox()!, annotation: selectedAnnotation, handle };
  }
  function transformDrag(drag: NonNullable<typeof dragRef.current>, end: Point, proportional: boolean): Annotation {
    if (!document || !drag.annotation) throw new Error(t('没有可调整的标注'));
    if (drag.node !== undefined) {
      const node = annotationNodes(drag.annotation)[drag.node];
      return editAnnotationNode(drag.annotation, drag.node, { x: node.x + end.x - drag.start.x, y: node.y + end.y - drag.start.y }, document.width, document.height);
    }
    if (drag.rotating) {
      if (Math.hypot(end.x - drag.start.x, end.y - drag.start.y) < 1e-6) return drag.annotation;
      const center = rotationCenter(drag.annotation, measureText);
      if (Math.hypot(end.x - center.x, end.y - center.y) < 1) return drag.annotation;
      const degrees = (drag.annotation.rotation ?? 0) + (Math.atan2(end.y - center.y, end.x - center.x) - Math.atan2(drag.start.y - center.y, drag.start.x - center.x)) * 180 / Math.PI;
      return rotateAnnotation(drag.annotation, proportional ? Math.round(degrees / 15) * 15 : Math.round(degrees * 10) / 10);
    }
    if (!drag.handle) return translateAnnotation(drag.annotation, end.x - drag.start.x, end.y - drag.start.y, document.width, document.height, measureText);
    const bounds = resizeBounds(drag.annotation, measureText);
    const corner = rotatePoint({ x: bounds.x + (drag.handle.endsWith('e') ? bounds.width : 0), y: bounds.y + (drag.handle.startsWith('s') ? bounds.height : 0) }, rotationCenter(drag.annotation, measureText), drag.annotation.rotation ?? 0);
    return resizeFromHandle(drag.annotation, drag.handle, {
      x: corner.x + end.x - drag.start.x,
      y: corner.y + end.y - drag.start.y,
    }, document.width, document.height, proportional, measureText);
  }
  function removeAnnotation(id: string) {
    cancelDrag();
    setTimeline(state => state ? commit(state, { ...state.present, annotations: state.present.annotations.filter(a => a.id !== id) }) : state);
    setSelectedIds(ids => ids.filter(value => value !== id));
  }
  function measureText(line: string, size: number, visual?: TextVisual): number {
    // The first getContext call fixes the raster backend. Measuring from a GPU-backed context would make the
    // editor canvas round shadow edges differently than renderDocument's readback-friendly CPU surface.
    const context = canvasRef.current?.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error(t('图片画布尚未就绪，请稍后重试'));
    context.save(); context.font = annotationFont(size, visual);
    const width = context.measureText(line).width; context.restore(); return width;
  }
  function addAnnotation(annotation: Annotation) {
    if (annotation.type === 'spotlight' && (annotation.width < 1 || annotation.height < 1)) {
      setNotice({ type: 'error', text: t('聚光区域至少为 1 × 1 像素，请拖出矩形范围。') }); return;
    }
    if (document && (document.annotations.length >= 2000 || document.annotations.reduce((sum, item) => sum + (item.points?.length ?? 0), 0) + (annotation.points?.length ?? 0) > maxDrawingPoints)) {
      setNotice({ type: 'error', text: t('最多保留 2000 个标注、100000 个画笔点；请删除部分标注后重试。') }); return;
    }
    setTimeline(state => {
      if (!state) return state;
      return commit(state, { ...state.present, annotations: [...state.present.annotations, ownedAnnotation(state.present, annotation)] });
    });
  }
  function ownedAnnotation(current: EditorDocument, annotation: Annotation): Annotation {
    const imageId = current.imageLayers
      ? hitTestImageLayers(current.imageLayers, annotation)?.id ?? current.imageLayers.find(layer => layer.id === selectedImageId)?.id ?? current.imageLayers[current.imageLayers.length - 1].id
      : imageAtPoint(current, annotation);
    return imageId ? { ...annotation, imageId } : annotation;
  }
  function startTextEdit(annotation: Annotation, existing: boolean) {
    const current = timelineRef.current?.present;
    if (!current || !finishInlineText()) return;
    if (!existing && current.annotations.length >= 2000) { setNotice({ type: 'error', text: t('最多保留 2000 个标注，请删除部分标注后重试。') }); return; }
    cancelDrag(); setSelectedIds(existing ? [annotation.id] : []);
    const session = { annotation: existing ? annotation : ownedAnnotation(current, annotation), existing, value: existing ? annotation.text ?? '' : '', composing: false };
    textEditRef.current = session; setTextEdit(session);
  }
  function changeText(value: string, id: string) {
    const session = textEditRef.current;
    if (!session || session.annotation.id !== id) return;
    const next = { ...session, value };
    textEditRef.current = next; setTextEdit(next);
  }
  function cancelTextEdit(id?: string) {
    if (id && textEditRef.current?.annotation.id !== id) return;
    textEditRef.current = undefined; setTextEdit(undefined);
  }
  function finishTextEdit(id?: string): EditorDocument | undefined {
    const current = timelineRef.current, session = textEditRef.current;
    if (!current) return;
    if (!session || id && session.annotation.id !== id) return current.present;
    if (session.composing) throw new Error(t('请先完成输入法候选文字，再结束编辑。'));
    const next = applyTextEdit(current.present, session.annotation, session.value, session.existing);
    cancelTextEdit(session.annotation.id);
    if (next !== current.present) {
      const updated = commit(current, next);
      timelineRef.current = updated; setTimeline(updated);
    }
    return next;
  }
  function finishInlineText(id?: string): boolean {
    try { finishTextEdit(id); return true; }
    catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); textInputRef.current?.focus(); return false; }
  }
  function applyCrop(rectangle: Rect) {
    if (!document || !timeline || busy || dragRef.current) return;
    try {
      const value = cropInputRect(rectangle, document.crop, cropAspect);
      setTimeline(commit(timeline, cropDocument(document, value))); setCropError(undefined); setNotice(undefined);
    }
    catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function updateCropInputs(value: Rect, aspect = cropAspect, normalize = false) {
    if (!document) return;
    setCropInputs(value);
    try {
      const next = cropInputRect({ ...value, x: value.x + document.crop.x, y: value.y + document.crop.y }, document.crop, aspect);
      if (normalize) setCropInputs({ ...next, x: next.x - document.crop.x, y: next.y - document.crop.y });
      setSelection(next); setCropError(undefined);
    } catch (error) { setSelection(undefined); setCropError(errorMessage(error)); }
  }
  function changeCropInput(key: keyof Rect, value: number) {
    if (!document) return;
    const next = { ...cropInputs, [key]: value }, ratio = cropRatio(cropAspect, document.crop);
    if (ratio && key === 'width') next.height = Math.floor(value / ratio.width) * ratio.height;
    else if (ratio && key === 'height') next.width = Math.floor(value / ratio.height) * ratio.width;
    updateCropInputs(next);
  }
  function updateCropDrag(start: Point, end: Point) {
    if (!document) return;
    const box = canvasBox(), layout = documentLayout(document);
    if (!box) return;
    const value = cropSelection(start, end, document.crop, cropAspect,
      cropSnap ? { x: 8 * layout.width / box.width, y: 8 * layout.height / box.height } : undefined);
    updateCropInputs({ ...value, x: value.x - document.crop.x, y: value.y - document.crop.y });
  }
  function applyFrame(frame: FrameStyle) {
    if (!document || !timeline) return;
    try {
      const next = { ...document, frame }; documentLayout(next);
      setTimeline(commit(timeline, next)); setNotice(undefined);
    } catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function applyMockupStyle(mockup: MockupStyle) {
    if (!document || !timeline || busy) return;
    const current = document.mockup;
    if (current && current.presetId === mockup.presetId && current.rotationX === mockup.rotationX &&
        current.rotationY === mockup.rotationY && current.rotationZ === mockup.rotationZ &&
        current.perspective === mockup.perspective) return;
    try {
      setTimeline(commit(timeline, { ...document, mockup }));
      setNotice(undefined);
    } catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function applyMockupPreset(preset: MockupPreset) {
    applyMockupStyle(mockupForPreset(preset));
  }
  function restoreCrop() {
    if (!document || !timeline) return;
    try {
      const next = { ...document, crop: { x: 0, y: 0, width: document.width, height: document.height } };
      documentLayout(next); setTimeline(commit(timeline, next)); setNotice(undefined);
    } catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function point(event: Pick<ReactPointerEvent<HTMLCanvasElement | HTMLButtonElement>, 'currentTarget' | 'clientX' | 'clientY'>, clampOutside = false): Point | null {
    if (!document) return null;
    const bounds = canvasBox();
    if (!bounds) return null;
    if (event.currentTarget instanceof HTMLButtonElement || layoutMode) return documentLayoutPoint({ x: event.clientX, y: event.clientY }, bounds, document);
    return documentPoint({ x: event.clientX, y: event.clientY }, bounds, document, clampOutside);
  }
  function canvasBox(): DOMRect | undefined {
    return dragRef.current?.bounds ?? canvasRef.current?.getBoundingClientRect();
  }
  function imageLayoutPoint(event: { clientX: number; clientY: number }): Point | null {
    const bounds = canvasBox();
    if (!document || !bounds) return null;
    return documentLayoutPoint({ x: event.clientX, y: event.clientY }, bounds, document);
  }
  function flipImage(axis: 'horizontal' | 'vertical') {
    if (!document || !timeline || busy || dragRef.current || textEdit) return;
    try { setTimeline(commit(timeline, flipDocument(document, axis))); setNotice(undefined); }
    catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
  }
  function moveImage(dx: number, dy: number) {
    if (!document || !selectedImage) return;
    const delta = documentVector({ x: dx, y: dy }, document);
    applyImagePose({ x: selectedImage.x + delta.x, y: selectedImage.y + delta.y });
  }
  function annotation(start: Point, end: Point, circular = false, pixelSeed?: number): Annotation {
    const rect = tool === 'ellipse' ? ellipseRect(start, end, document!.width, document!.height, circular) : normalizeRect(start, end, document!.width, document!.height);
    const next: Annotation = {
      ...rect, id: crypto.randomUUID(), type: tool === 'crop' || tool === 'select' ? 'rectangle' : tool, color, stroke,
      ...(tool === 'arrow' || tool === 'line' ? { x: start.x, y: start.y, end } : {}),
      ...((tool === 'rectangle' || tool === 'ellipse') && shapeFilled ? { filled: true } : {}),
      ...(tool === 'rectangle' && cornerRadius > 0 ? { cornerRadius } : {}),
      ...((tool === 'rectangle' || tool === 'ellipse' || tool === 'line' || tool === 'arrow') && lineStyle !== 'solid' ? { lineStyle } : {}),
      ...(tool === 'highlight' ? { color: highlightColor, opacity: highlightOpacity / 100 } : {}),
      ...(tool === 'redact' && redactionMode !== 'opaque' ? { redaction: redactionMode, strength: redactionStrength } : {}),
      ...(tool === 'redact' && redactionMode === 'random-pixelate' ? { pixelSeed: parsePixelSeed(pixelSeed) } : {}),
    };
    return next.type === 'arrow' ? setArrowStyle(next, arrowStyle, document!.width, document!.height) : next;
  }
  function freehand(points: Point[], smoothing = false): Annotation {
    const path = smoothing ? smoothFreehandPoints(points) : points.map(point => ({ ...point }));
    return { ...freehandBounds(path), id: crypto.randomUUID(), type: 'freehand', color, stroke, points: path };
  }
  function changeDrawingColor(value: string) {
    if (tool === 'text') setTextStyle({ ...newTextStyle, color: value });
    else setColor(value);
  }
  function pointerDown(event: ReactPointerEvent<HTMLCanvasElement>) {
    const document = timelineRef.current?.present;
    if (busy || !document || !image || event.button !== 0) return;
    const start = point(event);
    if (layoutMode) {
      if (!imageAssetsReady || !document.imageLayers) return;
      const selected = start ? hitTestImageLayers(document.imageLayers, start) : undefined;
      setSelectedImageId(selected?.id);
      if (selected && start) {
        event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = { start, current: start, bounds: canvasBox()!, image: { id: selected.id, action: 'move', document } };
      }
      return;
    }
    if (tool !== 'crop') {
      const selected = start ? hitTestAnnotations(tool !== 'select' ? document.annotations.filter(a => a.type !== 'spotlight') : document.annotations, start, 6 / scale, measureText) : undefined;
      if (event.shiftKey && (selected || tool === 'select')) {
        if (selected) {
          event.preventDefault(); event.currentTarget.focus();
          setSelectedIds(ids => ids.includes(selected.id) ? ids.filter(id => id !== selected.id) : [...ids, selected.id]);
        }
        return;
      }
      const ids = selected ? selectedIds.includes(selected.id) ? selectedIds : [selected.id] : [];
      setSelectedIds(ids);
      if (selected && start) {
        event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId);
        const bounds = canvasBox()!;
        dragRef.current = ids.length > 1 ? { start, current: start, bounds, group: { annotations: document.annotations, ids } } : { start, current: start, bounds, annotation: selected };
        setHoveredAnnotation(true);
        return;
      }
      if (tool === 'select') {
        if (start && document.imageStack) {
          const id = imageAtPoint(document, start);
          const item = document.imageStack.find(item => item.id === id);
          if (item && start.x < item.width) void toggleImageLayout(item.id);
        } else if (start && document.imageLayers) {
          const layer = hitTestImageLayers(document.imageLayers, start);
          if (layer) void toggleImageLayout(layer.id);
        }
        return;
      }
    }
    if (!start) return;
    if (tool === 'counter') {
      try { addAnnotation(createCounter(document.annotations, start, counterSize, counterColor, document.width, document.height)); setNotice(undefined); }
      catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
      return;
    }
    let pixelSeed: number | undefined;
    if (tool === 'highlight' || tool === 'redact') {
      try {
        if (tool === 'redact' && redactionMode === 'random-pixelate') pixelSeed = createPixelSeed();
        const candidate = annotation(start, start, false, pixelSeed);
        editAnnotation(candidate, tool === 'highlight' ? { opacity: highlightOpacity / 100 } : { redaction: redactionMode, ...(redactionMode !== 'opaque' ? { strength: redactionStrength } : {}) });
        setNotice(undefined);
      } catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); return; }
    }
    if (tool === 'text') {
      event.preventDefault();
      try {
        const style = parseTextStyle(newTextStyle);
        startTextEdit({ ...start, width: 0, height: 0, id: crypto.randomUUID(), type: 'text', color: style.color, stroke: style.fontSize / 5,
          ...(textVisual !== 'plain' ? { textVisual } : {}) }, false);
      } catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { start, current: start, bounds: canvasBox()!, ...(pixelSeed !== undefined ? { pixelSeed } : {}), ...(tool === 'freehand' ? { points: [start], smoothing: freehandSmoothing } : {}) };
  }
  function pointerMove(event: ReactPointerEvent<HTMLCanvasElement | HTMLButtonElement>) {
    if (!document) return;
    if (!dragRef.current) {
      const location = !busy && (layoutMode || tool !== 'crop') ? point(event) : null;
      setHoveredAnnotation(Boolean(location && (layoutMode ? hitTestImageLayers(document.imageLayers ?? [], location) : hitTestAnnotations(tool !== 'select' ? document.annotations.filter(a => a.type !== 'spotlight') : document.annotations, location, 6 / scale, measureText))));
      return;
    }
    const end = point(event, true);
    if (!end) return;
    dragRef.current.current = end;
    if (dragRef.current.image) {
      try { setImageDraft(transformLayoutDrag(dragRef.current, end, event.shiftKey, true)); }
      catch (error) { cancelDrag(); setNotice({ type: 'error', text: errorMessage(error) }); }
    } else if (dragRef.current.annotation || dragRef.current.group) {
      try {
        const drag = dragRef.current;
        if (drag.group) setMoveDraft(translateAnnotations(drag.group.annotations, drag.group.ids, end.x - drag.start.x, end.y - drag.start.y, document.width, document.height, measureText));
        else {
          const next = transformDrag(drag, end, event.shiftKey);
          setMoveDraft(document.annotations.map(a => a.id === next.id ? next : a));
        }
      }
      catch (error) { cancelDrag(); setNotice({ type: 'error', text: errorMessage(error) }); }
    } else if (tool === 'freehand' && dragRef.current.points) {
      const points = dragRef.current.points, last = points[points.length - 1];
      if (Math.hypot(end.x - last.x, end.y - last.y) < 0.5) return;
      if (points.length === maxFreehandPoints) {
        setNotice({ type: 'error', text: t('单笔已达到 4096 个采样点并结束，请松开鼠标后继续绘制。') });
        addAnnotation(freehand(points, dragRef.current.smoothing)); dragRef.current = null; setDraft(undefined); return;
      }
      points.push(end); setDraft(freehand(points, dragRef.current.smoothing));
    } else if (tool === 'crop') {
      try { updateCropDrag(dragRef.current.start, end); }
      catch (error) { cancelDrag(); setNotice({ type: 'error', text: errorMessage(error) }); }
    } else setDraft(annotation(dragRef.current.start, end, event.shiftKey, dragRef.current.pixelSeed));
  }
  function pointerUp(event: ReactPointerEvent<HTMLCanvasElement | HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const end = point(event, true);
    if (!end) return;
    dragRef.current = null;
    setDraft(undefined);
    setMoveDraft(undefined);
    setImageDraft(undefined);
    if (drag.image) {
      try { commitImageLayout(transformLayoutDrag(drag, end, event.shiftKey, false)); }
      catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
      return;
    }
    if (drag.group && document && timeline) {
      try {
        const annotations = translateAnnotations(drag.group.annotations, drag.group.ids, end.x - drag.start.x, end.y - drag.start.y, document.width, document.height, measureText);
        if (annotations !== document.annotations) setTimeline(commit(timeline, { ...document, annotations }));
      } catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
      return;
    }
    if (drag.annotation && document) {
      try {
        const next = transformDrag(drag, end, event.shiftKey);
        if (next !== drag.annotation) { replaceAnnotation(next); setNotice(undefined); }
      }
      catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
      return;
    }
    if (tool === 'freehand' && drag.points) {
      const last = drag.points[drag.points.length - 1];
      if (Math.hypot(end.x - last.x, end.y - last.y) >= 0.5) {
        if (drag.points.length < maxFreehandPoints) drag.points.push(end);
        else setNotice({ type: 'error', text: t('单笔已达到 4096 个采样点并结束，请继续绘制下一笔。') });
      }
      addAnnotation(freehand(drag.points, drag.smoothing)); return;
    }
    if (tool === 'crop') {
      try { updateCropDrag(drag.start, end); }
      catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
      return;
    }
    if (Math.hypot(end.x - drag.start.x, end.y - drag.start.y) < 2) return;
    addAnnotation(annotation(drag.start, end, event.shiftKey, drag.pixelSeed));
  }
  function moveHistory(direction: 'undo' | 'redo') {
    setTimeline(value => value ? (direction === 'undo' ? undo(value) : redo(value)) : value);
  }

  useEffect(() => {
    if (!libraryFocusRequest.current || busy || document || picker || feature || settingsOpen) return;
    const target = libraryFocusRequest.current === 'entry' ? libraryRef.current?.querySelector<HTMLButtonElement>('.library-open') : undefined;
    libraryFocusRequest.current = undefined;
    (target ?? librarySearchRef.current ?? librarySearchButtonRef.current)?.focus();
  });

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const target = event.target;
      const modifier = event.metaKey || event.ctrlKey;
      const exportShortcut = modifier && event.key.toLowerCase() === 's' && target instanceof HTMLElement && Boolean(target.closest('.image-export-controls'));
      if (modifier && event.key === ',') { event.preventDefault(); if (!settingsOpen) openSettings(); return; }
      if (modifier && event.key.toLowerCase() === 'f' && !document && !busy && !picker && !feature && !settingsOpen) {
        event.preventDefault(); setLibrarySearchOpen(true); librarySearchRef.current?.focus(); return;
      }
      if (!exportShortcut && target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      if (busy || picker || feature) return;
      if (event.key === 'Escape') {
        // Preferences is a native dialog: it cancels itself, and preventing that here would trap it open.
        if (settingsOpen) return;
        event.preventDefault();
        if (!document) { setLibrarySelected(undefined); return; }
        if (replacingImage) { replaceDragDepth.current = 0; setReplaceDropReady(false); setReplacingImage(false); return; }
        if (editorMode === 'preview') { changeEditorMode('annotate'); return; }
        cancelDrag(); setSelectedIds([]); setSelectedImageId(undefined); setSelection(undefined); return;
      }
      if (dragRef.current) { event.preventDefault(); return; }
      if (modifier && event.key.toLowerCase() === 'a' && document) { event.preventDefault(); selectAllAnnotations(); return; }
      if (modifier && event.key.toLowerCase() === 's' && document) { event.preventDefault(); void (event.shiftKey ? saveProject() : saveImage()); return; }
      if (modifier && event.key.toLowerCase() === 'z' && document) { event.preventDefault(); moveHistory(event.shiftKey ? 'redo' : 'undo'); return; }
      if (modifier && event.key.toLowerCase() === 'o') { event.preventDefault(); void (event.shiftKey ? openProject() : importImage()); return; }
      if (modifier && event.key.toLowerCase() === 'n') { event.preventDefault(); void showSources(); return; }
      if (modifier && (event.key === '=' || event.key === '+') && document) { event.preventDefault(); zoomIn(); return; }
      if (modifier && event.key === '-' && document) { event.preventDefault(); zoomOut(); return; }
      if (modifier && event.key === '0' && document) { event.preventDefault(); setManualScale(undefined); return; }
      if (modifier && event.key.toLowerCase() === 'c' && document && !window.getSelection()?.toString()) { event.preventDefault(); void copyImage(); return; }
      if (!modifier && document) {
        if (layoutMode && selectedImage && !event.altKey) {
          const offsets: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
          const offset = offsets[event.key];
          if (offset) { event.preventDefault(); const step = event.shiftKey ? 10 : 1; moveImage(offset.x * step, offset.y * step); return; }
        }
        if (tool !== 'crop' && selectedIds.length && !event.altKey) {
          const offsets: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
          const offset = offsets[event.key];
          if (offset) { event.preventDefault(); const step = event.shiftKey ? 10 : 1; moveAnnotation(offset.x * step, offset.y * step); return; }
          if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); removeSelectedAnnotations(); return; }
        }
        const value = tools.find(item => item.key.toLowerCase() === event.key.toLowerCase());
        if (value) { event.preventDefault(); selectTool(value.id); }
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });

  const layout = document ? documentLayout(document) : { width: 1, height: 1, insetX: 0, insetY: 0 };
  const fitScale = document ? Math.min(1, view.width / layout.width, view.height / layout.height) : 1;
  // Auto-fit follows layout changes. Manual zoom always refers to source pixels.
  const scale = manualScale ?? fitScale;
  const minimumScale = Math.min(0.1, fitScale);
  const zoomIn = () => setManualScale(Math.min(4, scale * 1.25));
  const zoomOut = () => setManualScale(Math.max(minimumScale, scale / 1.25));
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const zoomWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (dragRef.current) return;
      setManualScale(current => Math.min(4, Math.max(minimumScale, (current ?? fitScale) * Math.exp(-event.deltaY * 0.01))));
    };
    stage.addEventListener('wheel', zoomWheel, { passive: false });
    return () => stage.removeEventListener('wheel', zoomWheel);
  }, [fitScale, minimumScale, Boolean(document)]);
  const isZoomOverflow = document && (scale * layout.width > view.width + 44 || scale * layout.height > view.height + 44);
  const toolInfo = tools.find(item => item.id === tool)!;
  const styleContextTool = selectedAnnotation ? tools.find(item => item.id === selectedAnnotation.type) : toolInfo;
  const previewAnnotation = (moveDraft ?? document?.annotations ?? []).find(a => a.id === selectedId);
  const selectedRects = canvasRef.current && !textEdit ? (moveDraft ?? document?.annotations ?? []).filter(a => selectedIds.includes(a.id)).map(a => selectedIds.length === 1 ? resizeBounds(a, measureText) : rotatedBounds(a, measureText)) : [];
  const selectedBounds = selectedRects.length ? {
    x: Math.min(...selectedRects.map(r => r.x)), y: Math.min(...selectedRects.map(r => r.y)),
    width: Math.max(...selectedRects.map(r => r.x + r.width)) - Math.min(...selectedRects.map(r => r.x)),
    height: Math.max(...selectedRects.map(r => r.y + r.height)) - Math.min(...selectedRects.map(r => r.y)),
  } : undefined;
  const ordinaryLayers = document?.annotations.filter(a => a.type !== 'redact' && a.type !== 'spotlight') ?? [];

  const inlineAnnotation = textEdit ? { ...textEdit.annotation, text: textEdit.value } : undefined;
  const inlineBounds = inlineAnnotation && canvasRef.current ? annotationBounds(inlineAnnotation, measureText) : undefined;
  const inlineInset = inlineAnnotation ? textVisualMetrics(annotationFontSize(inlineAnnotation.stroke), inlineAnnotation.textVisual).inset : 0;
  const handles: { id: ResizeHandle; label: string }[] = [
    { id: 'nw', label: t('左上缩放控制点') }, { id: 'ne', label: t('右上缩放控制点') },
    { id: 'sw', label: t('左下缩放控制点') }, { id: 'se', label: t('右下缩放控制点') },
  ];
  function resizeLabel(handle: ResizeHandle) {
    const left = handle.endsWith('w') !== Boolean(document?.flip?.horizontal);
    const top = handle.startsWith('n') !== Boolean(document?.flip?.vertical);
    // Translate each corner as a unit so languages can choose their own word order.
    return left ? top ? t('左上缩放控制点') : t('左下缩放控制点') : top ? t('右上缩放控制点') : t('右下缩放控制点');
  }

  return <div className={`app-shell${document ? ' is-editing' : ''}`} onPointerDownCapture={event => {
    if (!textEditRef.current || event.target instanceof HTMLElement && event.target.closest('[data-inline-text-editor]')) return;
    if (textEditRef.current.composing) textInputRef.current?.blur();
    if (!finishInlineText()) { event.preventDefault(); event.stopPropagation(); }
  }}>
    <main className="workspace">
      {notice && <div className={`notice ${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}>{notice.type === 'error' ? <WarningCircle size={19} /> : <CheckCircle size={19} />}<span>{notice.type === 'error' ? <PermissionSummary error={notice.text} /> : notice.text}{notice.type === 'error' && <PermissionHelp key={notice.text} error={notice.text} disabled={busy} />}</span><button aria-label={t('关闭提示')} onClick={() => setNotice(undefined)}><X size={16} /></button></div>}
      {!document ? <section className="home">
        <header className="home-head">
          <div className="home-brand" aria-label="EasyShot"><span className="brand-mark"><BrandMark size={20} /></span><h1>EasyShot</h1></div>
          <div className="home-actions" role="toolbar" aria-label={t('捕捉与工具')}>
            <button className="home-tool home-create home-capture-menu" aria-label={t('新建截图')} title={`${t('选择截图方式')} (⌘/Ctrl N)`} onClick={() => void showSources()} disabled={busy || Boolean(feature) || picker}><Monitor size={19} /><CaretDown className="home-capture-caret" size={9} /></button>
            <button className="home-tool" aria-label={t('框选截图')} title={t('直接框选截图')} onClick={() => void captureRegion()} disabled={busy || Boolean(feature) || picker}><Scan size={20} /></button>
            <button className="home-tool" aria-label={t('录屏')} title={t('录屏')} onClick={() => run(async () => { unwrap(await window.easyshot.openRecordingToolbar()); })} disabled={busy || Boolean(feature) || picker}><Record size={20} /></button>
            <button className="home-tool" aria-label={t('新建白板')} title={t('一张纯白画布，打开就能画')} onClick={() => openWhiteboard()} disabled={busy || Boolean(feature) || picker}><ChalkboardSimple size={20} /></button>
            <span className="home-divider" aria-hidden="true" />
            <button className="home-tool" aria-label={t('导入图片')} title={`${t('导入图片')} (⌘/Ctrl O)`} onClick={() => void importImage()} disabled={busy || Boolean(feature) || picker}><Images size={20} /></button>
            <details className="home-more" onToggle={event => {
              const node = event.currentTarget;
              if (!node.open) return;
              const dismiss = (pointer: Event) => {
                if (pointer.target instanceof Node && node.contains(pointer.target)) return;
                node.open = false;
                globalThis.document.removeEventListener('pointerdown', dismiss);
              };
              globalThis.document.addEventListener('pointerdown', dismiss);
            }} onClick={event => {
              if (event.target instanceof HTMLElement && event.target.closest('button')) event.currentTarget.open = false;
            }} onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false;
            }} onKeyDown={event => {
              if (event.key === 'Escape') {
                event.currentTarget.open = false;
                event.currentTarget.querySelector('summary')?.focus();
                event.stopPropagation();
                return;
              }
              if (!event.currentTarget.open || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
              const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.home-menu button:not(:disabled)')];
              if (!items.length) return;
              event.preventDefault();
              const current = items.indexOf(globalThis.document.activeElement as HTMLButtonElement);
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                : event.key === 'ArrowDown' ? (current + 1) % items.length
                : current <= 0 ? items.length - 1 : current - 1;
              items[next]?.focus();
            }}>
              <summary className="home-tool" aria-label={t('更多操作')} title={t('更多操作')}><DotsThree size={20} weight="bold" /></summary>
              <div className="home-menu">
                <button aria-label={t('打开项目')} disabled={busy || Boolean(feature) || picker} onClick={() => void openProject()}><FolderOpen size={17} />{t('打开项目')}</button>
                <button aria-label={t('录制设置')} disabled={busy || Boolean(feature) || picker} onClick={() => void run(async () => { unwrap(await window.easyshot.openRecordingToolbar()); })}><Record size={17} />{t('录制设置')}</button>
                <button aria-label={t('滚动截图')} disabled={busy || Boolean(feature) || picker} onClick={showScroll}><ArrowsDownUp size={17} />{t('滚动截图')}</button>
                <button aria-label={t('重复选区截图')} disabled={busy || Boolean(feature) || picker || !repeatAvailable} onClick={() => void captureRegion(true)}><ArrowClockwise size={17} />{t('重复上次选区')}</button>
                <span className="menu-divider" />
                <button aria-label={t('框选识别文字')} disabled={busy || Boolean(feature) || picker} onClick={() => void recognizeRegion()}><TextAa size={17} />{t('识别文字')}</button>
                <button aria-label={t('框选识别二维码')} disabled={busy || Boolean(feature) || picker} onClick={() => void recognizeRegion('qr')}><Scan size={17} />{t('识别二维码')}</button>
                <button aria-label={t('条码与二维码工具')} disabled={busy || Boolean(feature) || picker} onClick={() => { setCodesPng(''); setFeature('codes'); }}><GridFour size={17} />{t('二维码工具')}</button>
              </div>
            </details>
            {quickRestoreCount > 0 && <button className="home-tool home-restore" aria-label={t('恢复最近关闭浮层')} title={t('恢复最近关闭浮层')} onClick={() => {
              run(async () => { const count = unwrap(await window.easyshot.restoreQuickAccess()); setQuickRestoreCount(0); setNotice({ type: 'success', text: t('已恢复 {count} 项快捷浮窗', { count }) }); });
            }}><ClockCounterClockwise size={20} /><span className="restore-count">{quickRestoreCount}</span></button>}
            <span className="home-divider" aria-hidden="true" />
            <button className="home-tool" aria-label={t('设置')} title={`${t('设置')} (⌘/Ctrl ,)`} onClick={() => openSettings()}><GearSix size={20} /></button>
          </div>
        </header>
        <div className="home-library">
        {historyWarning && <div className="library-error" role="alert">{historyWarning}</div>}
        {historyReadError && <div className="library-error" aria-label={t('图片历史读取错误')} role="alert">{t('图片历史读取失败：{error}', { error: historyReadError })}<button disabled={busy} onClick={() => void retryHistory()}>{t('重试读取图片历史')}</button></div>}
        {recordingHistoryError && <div className="library-error" aria-label={t('录屏历史读取错误')} role="alert">{t('录屏历史读取失败：{error}', { error: recordingHistoryError })}<button disabled={busy} onClick={() => void refreshRecordingHistory()}>{t('重试读取录屏历史')}</button></div>}
        {interruptedRecordings > 0 && <div className="library-error" role="status">{t('检测到 {count} 个中断录制分块，保留在应用数据的 recordings 目录中。它们可能不完整，未混入可播放的录制列表。', { count: interruptedRecordings })}</div>}
        {pendingRecordingDeletions > 0 && <div className="library-error" role="status">{t('{count} 个已确认删除的录屏项目尚未清理完毕，仍占用本地空间。', { count: pendingRecordingDeletions })}<button disabled={busy} onClick={() => void cleanupRecordingDeletions()}>{t('重试录屏项目清理')}</button></div>}
        <div className="library-head">
          <h2>{t('最近捕捉')}</h2>
          <span className="library-count" aria-label={t('历史结果数量')} aria-live="polite">{visibleHistory.length} / {historyTotalKnown ? allHistory.length : '…'}</span>
          {librarySpan !== 'all' && <button className="library-time-filter" aria-label={t('清除时间筛选：{range}', { range: librarySpanLabel })} title={t('清除时间筛选：{range}', { range: librarySpanLabel })} onClick={() => setLibrarySpan('all')}><Timer size={14} aria-hidden="true" /><span>{librarySpanLabel}</span><X size={12} aria-hidden="true" /></button>}
          <div className="library-toolbar">
          <div className="library-views" role="group" aria-label={t('图库视图')}>
            <button className="home-tool" aria-label={t('图标视图')} title={t('图标视图')} aria-pressed={libraryView === 'icons'} onClick={() => setLibraryView('icons')}><GridFour size={18} /></button>
            <button className="home-tool" aria-label={t('列表视图')} title={t('列表视图')} aria-pressed={libraryView === 'list'} onClick={() => setLibraryView('list')}><ListBullets size={19} /></button>
          </div>
          <details className="library-arrange" onToggle={event => {
            const node = event.currentTarget;
            if (!node.open) return;
            const dismiss = (pointer: Event) => {
              if (pointer.target instanceof Node && node.contains(pointer.target)) return;
              node.open = false;
              globalThis.document.removeEventListener('pointerdown', dismiss);
            };
            globalThis.document.addEventListener('pointerdown', dismiss);
          }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false; }} onKeyDown={event => { if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus(); event.stopPropagation(); } }}>
            <summary className="home-tool" aria-label={t('排列选项')} title={t('排列选项')}><Rows size={18} /><CaretDown size={11} /></summary>
            <div className="home-menu library-arrange-menu">
              <label>{t('排序')}<select aria-label={t('历史排序')} value={librarySort} onChange={event => setLibrarySort(event.target.value as HistorySort)}><option value="newest">{t('最新在前')}</option><option value="oldest">{t('最早在前')}</option><option value="name">{t('名称')}</option></select></label>
              <label>{t('分组')}<select aria-label={t('历史分组')} value={libraryGrouping} onChange={event => setLibraryGrouping(event.target.value as HistoryGrouping)}><option value="none">{t('不分组')}</option><option value="date">{t('日期')}</option><option value="kind">{t('类型')}</option></select></label>
              <label>{t('时间')}<select aria-label={t('历史时间范围')} value={librarySpan} onChange={event => setLibrarySpan(event.target.value as HistorySpan)}><option value="all">{t('全部')}</option><option value="24h">{t('最近 24 小时')}</option><option value="7d">{t('最近 7 天')}</option><option value="30d">{t('最近 30 天')}</option></select></label>
            </div>
          </details>
          <div className="history-filters" role="group" aria-label={t('历史类型')}>
            <button aria-label={t('筛选全部历史')} title={t('全部')} aria-pressed={historyFilter === 'all'} onClick={() => setHistoryFilter('all')}><Stack size={17} /></button>
            <button aria-label={t('筛选图片历史')} title={t('图片#筛选')} aria-pressed={historyFilter === 'image'} onClick={() => setHistoryFilter('image')}><ImageSquare size={17} /></button>
            <button aria-label={t('筛选录屏历史')} title={t('录屏#筛选')} aria-pressed={historyFilter === 'recording'} onClick={() => setHistoryFilter('recording')}><Record size={17} /></button>
          </div>
          <div className="library-search">
            {librarySearchOpen ? <><input ref={librarySearchRef} type="search" aria-label={t('搜索历史')} placeholder={t('搜索')} value={libraryQuery} autoFocus onChange={event => setLibraryQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeLibrarySearch(); } }} /><button className="home-tool" aria-label={t('清除历史搜索')} title={t('清除历史搜索')} onClick={closeLibrarySearch}><X size={16} /></button></>
              : <button ref={librarySearchButtonRef} className="home-tool" aria-label={t('搜索历史')} title={`${t('搜索历史')} (⌘/Ctrl F)`} onClick={() => setLibrarySearchOpen(true)}><MagnifyingGlass size={19} /></button>}
          </div>
          </div>
        </div>
        <div ref={libraryRef} className={libraryBox ? 'library-sweeping' : undefined} aria-label={t('本地历史列表')} onKeyDown={libraryKeyDown}
          onPointerDown={libraryBoxDown} onPointerMove={libraryBoxMove} onPointerUp={libraryBoxUp} onPointerCancel={libraryBoxUp}>
        {!historyReady && !visibleHistory.length && !historyReadError && !recordingHistoryError ? <p className="sources-loading">{t('正在读取本地历史…')}</p>
        : historyReady && !visibleHistory.length ? <div className="library-empty">
          {historyFilter === 'recording' ? <Record size={40} weight="light" aria-hidden="true" /> : <Images size={40} weight="light" aria-hidden="true" />}
          <strong>{libraryQuery.trim() || librarySpan !== 'all' ? t('没有匹配项') : historyFilter === 'image' ? t('还没有截图记录') : historyFilter === 'recording' ? t('还没有录屏记录') : t('还没有本地记录')}</strong>
          {libraryFiltered && <button className="home-tool" aria-label={t('清除所有历史筛选')} title={t('清除所有历史筛选')} onClick={clearLibraryFilters}><ArrowCounterClockwise size={20} /></button>}
          {historyFilter === 'all' && !libraryQuery.trim() && librarySpan === 'all' && <button className="home-tool home-create" aria-label={t('捕捉屏幕')} title={`${t('选择截图方式')} (⌘/Ctrl N)`} onClick={() => void showSources()} disabled={busy || Boolean(feature) || picker}><Monitor size={22} /></button>}
        </div>
        : libraryGroups.map(group => <section className="library-group" key={group.key}>
          {libraryGrouping !== 'none' && <h3 className="library-group-title">{libraryGrouping === 'kind' ? t(group.key === 'image' ? '图片#筛选' : '录屏#筛选') : formatDate(new Date(Number(group.key)).toISOString())}</h3>}
          <div className={`${libraryView === 'list' ? 'library-list' : 'library-grid'}${appPreferences.historyDisplay.thumbnailSize === 'compact' ? ' library-compact' : ''}`}>{group.entries.map(entry => {
          const key = libraryKey(entry), checked = libraryChecked.includes(key);
          const label = entry.kind === 'image' ? entry.item.name : entry.item.name || formatDateTime(entry.item.createdAt);
          const pick = <input className="library-pick" type="checkbox" checked={checked}
            aria-label={t('选择 {name}', { name: label })}
            onClick={event => { event.stopPropagation(); if (event.shiftKey) event.preventDefault(); toggleLibraryEntry(key, event.shiftKey); }} onChange={() => undefined} />;
          if (entry.kind === 'recording') {
            const clip = entry.item;
            return <article className="library-card history-item recording" key={key} data-recording-id={clip.id} data-entry-key={key} data-checked={checked} data-selected={librarySelected === key}>
              {pick}
              <button className="library-open history-open" tabIndex={libraryTabKey === key ? 0 : -1} onFocus={() => setLibrarySelected(key)} aria-label={t('打开录屏 {name}', { name: clip.name || formatDateTime(clip.createdAt) })} title={formatDateTime(clip.createdAt)} disabled={busy} onClick={() => openRecording(clip)}>
                <span className="library-icon-stage"><RecordingLibraryThumbnail clip={clip} /></span>
                <span className="library-card-body"><strong>{clip.name || formatDate(clip.createdAt)}</strong><span>{(clip.durationMs / 1000).toFixed(1)} s</span></span>
                {libraryView === 'list' && <time className="library-date" dateTime={clip.createdAt}>{formatDateTime(clip.createdAt)}</time>}
              </button>
              <button className="library-card-delete" tabIndex={libraryTabKey === key ? 0 : -1} aria-label={t('删除录制')} title={t('删除录制')} disabled={busy} onClick={() => void removeRecording(clip)}><Trash size={14} /></button>
            </article>;
          }
          const item = entry.item;
          return <article className="library-card history-item" key={key} data-entry-key={key} data-checked={checked} data-selected={librarySelected === key}
            draggable={!busy} onDragStart={event => dragLibraryEntries(event, checked ? libraryCheckedEntries : [entry])}>
            {pick}
            <button className="library-open history-open" tabIndex={libraryTabKey === key ? 0 : -1} onFocus={() => setLibrarySelected(key)} aria-label={t('打开 {name}', { name: item.name })} title={item.name} disabled={busy} onClick={() => void openHistory(item.id)}>
              <span className="library-icon-stage"><img className="library-thumb" src={item.thumbnail} alt="" draggable={false} /></span>
              <span className="library-card-body"><strong>{item.name}</strong><span>{item.width} × {item.height}</span></span>
              {libraryView === 'list' && <time className="library-date" dateTime={item.createdAt}>{formatDateTime(item.createdAt)}</time>}
            </button>
            <button className="library-card-delete" tabIndex={libraryTabKey === key ? 0 : -1} aria-label={t('删除 {name}', { name: item.name })} title={t('移入系统废纸篓')} disabled={busy} onClick={() => void removeHistory(item)}><Trash size={14} /></button>
          </article>;
        })}</div></section>)}
        {libraryBox && <div className="library-marquee" style={libraryBox} aria-hidden="true" />}
        </div>
        {libraryCheckedEntries.length > 0 && <div className="library-selection" role="toolbar" aria-label={t('已选项目操作')}>
          <span className="library-selection-count">{t('已选 {count} 项', { count: libraryCheckedEntries.length })}</span>
          {libraryCheckedImages.length > 0 && <span className="library-selection-hint">{t('拖动任意选中项即可一起发送')}</span>}
          <button className="button secondary library-selection-drag" draggable={libraryCheckedImages.length > 0 && !busy}
            disabled={!libraryCheckedImages.length || busy}
            aria-label={t('拖到应用')} title={t('拖到应用')}
            onDragStart={event => dragLibraryEntries(event, libraryCheckedImages)}><HandGrabbing size={15} />{t('拖到应用')}</button>
          <button className="button secondary" disabled={busy} onClick={() => void removeLibraryChecked()}><Trash size={15} />{t('删除选中项')}</button>
          <button className="button secondary" onClick={clearLibraryChecked}><X size={15} />{t('取消选择')}</button>
        </div>}
        </div>
      </section> : <section className="editor" aria-label={t('图片编辑器')} data-mode={editorMode}>
        {editorMode !== 'preview' && <header className="editor-header">
          <div className="editor-heading">
            <button className="editor-back" aria-label={t('返回图库')} title={t('返回图库')} onClick={() => closeEditor()}><ArrowLeft size={18} /></button>
            <div className="editor-name" aria-hidden="true"><h1 title={capture?.name}>{capture?.name || t('未命名截图')}</h1><p><span data-testid="image-dimensions">{layout.width} × {layout.height} px</span><span> · </span><span data-testid="annotation-count">{(document?.annotations.length ?? 0) === 1 ? t('1 个标注') : t('{count} 个标注', { count: document?.annotations.length ?? 0 })}</span></p></div>
            {dirty && <span className="editor-unsaved-chip">{t('未保存')}</span>}
          </div>
          <div className="editor-tool-cluster">
          <div className="tool-group editor-image-tools" role="group" aria-label={t('图片工具')}>
            <button aria-label={t('裁剪')} title={`${t('裁剪')} (C)`} aria-pressed={!layoutMode && tool === 'crop'} disabled={busy || editorMode !== 'annotate'} className={`tool${!layoutMode && tool === 'crop' ? ' active' : ''}`} onClick={() => selectTool('crop')}><Crop size={18} /></button>
            <button aria-label={inspectorOpen ? t('隐藏属性面板') : t('显示属性面板')} title={inspectorOpen ? t('隐藏属性面板') : t('显示属性面板')} aria-pressed={inspectorOpen} disabled={busy} className={`tool inspector-toggle-btn${inspectorOpen ? ' active' : ''}`} onClick={() => setInspectorOpen(value => !value)}><SidebarSimple size={18} weight={inspectorOpen ? 'fill' : 'regular'} /></button>
            <button aria-label={t('向左旋转 90°')} title={t('向左旋转 90°')} disabled={busy || !document || editorMode !== 'annotate'} className="tool" onClick={() => void rotateImage(false)}><ArrowCounterClockwise size={18} /></button>
            <button aria-label={t('向右旋转 90°')} title={t('向右旋转 90°')} disabled={busy || !document || editorMode !== 'annotate'} className="tool" onClick={() => void rotateImage(true)}><ArrowClockwise size={18} /></button>
          </div>
          </div>
          <div className="tool-group editor-history-tools" role="group" aria-label={t('编辑历史')}>
            <button className="tool" aria-label={t('撤销')} title={t('撤销 (⌘/Ctrl Z)')} disabled={busy || !timeline?.past.length} onClick={() => moveHistory('undo')}><ArrowCounterClockwise size={18} /></button>
            <button className="tool" aria-label={t('重做')} title={t('重做 (⌘/Ctrl Shift Z)')} disabled={busy || !timeline?.future.length} onClick={() => moveHistory('redo')}><ArrowClockwise size={18} /></button>
          </div>
          <div className="toolbar-actions">
            <details className="editor-more editor-append" onToggle={event => {
              const node = event.currentTarget as HTMLDetailsElement;
              if (!node.open) return;
              const dismiss = (pointer: Event) => {
                if (pointer.target instanceof Node && node.contains(pointer.target)) return;
                node.open = false;
                globalThis.document.removeEventListener('pointerdown', dismiss);
              };
              globalThis.document.addEventListener('pointerdown', dismiss);
            }}>
              <summary className="toolbar-action-btn" aria-label={t('追加图片')} title={t('追加图片')} aria-disabled={busy || !image || (document.imageLayers?.length ?? document.imageStack?.length ?? 1) >= 20}
                onClick={event => { if (busy || !image || (document.imageLayers?.length ?? document.imageStack?.length ?? 1) >= 20) event.preventDefault(); }}><Plus size={16} /></summary>
              <div className="editor-append-menu">
                <button disabled={busy || !image || (document.imageLayers?.length ?? document.imageStack?.length ?? 1) >= 20} onClick={() => void appendImages()}><FolderOpen size={15} />{t('从文件添加…')}</button>
                <p className="editor-append-title">{t('本地历史')}</p>
                {historyImages.slice(0, 6).map(item => <button className="editor-append-item" key={item.id} aria-label={t('添加 {name} 到画布', { name: item.name })} title={t('拖到画布添加为独立图片，拖到底栏纵向拼接；点击添加到当前画布')} disabled={busy || !image || (document.imageLayers?.length ?? document.imageStack?.length ?? 1) >= 20}
                  draggable={Boolean(image) && !busy}
                  onDragStart={event => {
                    if (!image || busy) { event.preventDefault(); return; }
                    event.dataTransfer.clearData(); event.dataTransfer.setData(historyDragType, item.id); event.dataTransfer.effectAllowed = 'copy';
                  }}
                  onDragEnd={() => { imageDragDepth.current = 0; setDraggingImages(false); }}
                  onClick={() => addHistoryImage(item.id)}>
                  <img src={item.thumbnail} alt="" draggable={false} /><span>{item.name}<small>{item.width} × {item.height}</small></span>
                </button>)}
                {historyImages.length === 0 && <p className="editor-append-empty">{t('历史里还没有可添加的截图。')}</p>}
              </div>
            </details>
            <button className="toolbar-action-btn editor-whiteboard" aria-label={t('新建白板')} title={t('新建白板：把当前画布换成一张纯白页')} disabled={busy || Boolean(feature) || picker} onClick={() => openWhiteboard()}><ChalkboardSimple size={16} /></button>
            <button className="toolbar-action-btn" aria-label={t('图片布局')} title={layoutMode ? t('完成图片布局') : t('图片布局')} aria-pressed={layoutMode} disabled={busy || !image} onClick={() => void toggleImageLayout()}><GridFour size={16} /></button>
            <div className="toolbar-action-divider" />
            <button className={`toolbar-action-btn${bgPanelOpen ? ' pressed' : ''}`} aria-label={t('背景与留白')} title={t('背景与留白')} aria-pressed={bgPanelOpen} disabled={!document} onClick={() => { setBgPanelOpen(v => !v); setInspectorOpen(true); }}><FrameCorners size={16} /></button>
            <details className="editor-more" onToggle={event => {
              const node = event.currentTarget as HTMLDetailsElement;
              if (!node.open) return;
              const dismiss = (pointer: Event) => {
                if (pointer.target instanceof Node && node.contains(pointer.target)) return;
                node.open = false;
                globalThis.document.removeEventListener('pointerdown', dismiss);
              };
              globalThis.document.addEventListener('pointerdown', dismiss);
            }}>
              <summary aria-label={t('更多操作')} title={t('更多操作')}><DotsThree size={18} weight="bold" /></summary>
              <div className="editor-more-menu">
                <button disabled={busy || !image} onClick={() => void run(async () => { unwrap(await window.easyshot.pinImage(exportPng())); setNotice({ type: 'success', text: t('已置顶贴图') }); })}><PushPin size={15} />{t('置顶贴图')}</button>
                <div className="menu-divider" />
                <button disabled={busy || !image} onClick={() => void recognizeText()}><TextAa size={15} />{t('识别文字')}</button>
                <button disabled={busy || !image} onClick={() => void recognizeText('qr')}><Scan size={15} />{t('识别二维码')}</button>
                <button disabled={busy || Boolean(feature) || picker} onClick={() => { setCodesPng(image ? exportPng() : ''); setFeature('codes'); }}><Scan size={15} aria-hidden="true" />{t('条码与二维码工具')}</button>
              </div>
            </details>
          </div>
          <div className="editor-actions">
            <button className="icon-button" aria-label={t('复制图片')} title={t('复制图片 (⌘C)')} disabled={busy || !image} onClick={() => void copyImage()}><Copy size={16} /></button>
            <button className="button secondary save-project" aria-label={t('保存项目')} disabled={busy || !image} onClick={() => void saveProject()}><FloppyDisk size={16} /><span className="button-label">{t('保存项目')}</span></button>
            <button className="button primary editor-done editor-send-quick" aria-label={t('发送图片到快捷浮窗')} title={t('发送图片到快捷浮窗')} disabled={busy || !image} onClick={() => void sendQuickAccess(true)}><ShareNetwork size={16} /><span>{t('发送到快捷浮窗')}</span></button>
          </div>
        </header>}
        {editorMode === 'annotate' && <div className="editor-strip" role="toolbar" aria-label={t('样式与选项')} data-tool={layoutMode ? 'layout' : tool}>
          <div className="quick-style-context">
            <span className="quick-style-icon" aria-hidden="true" title={t(styleContextTool?.label ?? toolInfo.label)}>
              {styleContextTool ? <styleContextTool.icon size={17} /> : <Cursor size={17} />}
            </span>
            {!layoutMode && <strong>{t(styleContextTool?.label ?? toolInfo.label)}</strong>}
          </div>
          <span className="quick-style-divider" aria-hidden="true" />
          {layoutMode ? <>
            <span className="strip-tag">{t('图片布局')}</span>
            <span className="strip-hint">{t('拖动移动 · 角点缩放 · 圆点旋转 · Esc 取消')}</span>
            <button className="button secondary strip-end" disabled={busy} onClick={() => void toggleImageLayout()}><GridFour size={16} />{t('完成图片布局')}</button>
          </> : tool === 'crop' ? <>
            <label className="strip-field">{t('裁剪比例')}<select aria-label={t('裁剪比例')} value={cropAspect} disabled={busy || Boolean(dragRef.current)}
              onChange={event => {
                const aspect = event.target.value as CropAspect;
                setCropAspect(aspect); updateCropInputs(cropInputs, aspect, true);
              }}>
              <option value="free">{t('自由比例')}</option><option value="original">{t('当前图像比例')}</option>
              {captureAspects.filter(item => item.value !== 'free').map(item => <option key={item.value} value={item.value}>{t(item.label)}</option>)}
            </select></label>
            <label className="quick-setting strip-check"><input type="checkbox" aria-label={t('吸附图像边缘')} checked={cropSnap} disabled={busy || Boolean(dragRef.current)} onChange={event => setCropSnap(event.target.checked)} />{t('吸附图像边缘')}</label>
            <span className="strip-divider" />
            {cropFields.map(([key, label], index) => <label className="strip-number" key={key}>{t(label)}<input aria-label={t('裁剪{label}', { label: t(label) })} type="number" min={index < 2 ? 0 : 1} max={index % 2 === 0 ? document.crop.width : document.crop.height} step="1" value={Number.isFinite(cropInputs[key]) ? cropInputs[key] : ''} disabled={busy || Boolean(dragRef.current)} aria-invalid={Boolean(cropError)} aria-describedby="crop-error" onChange={event => changeCropInput(key, event.target.valueAsNumber)} /><span>px</span></label>)}
            <span className="strip-hint">{t('裁剪像素')}<InfoTip label={t('裁剪像素说明')}>{t('比例联动宽高；编辑后不吸附边缘。')}</InfoTip></span>
            <span className="strip-note" data-testid="crop-preview-size" aria-live="polite">{selection ? t('待应用：{width} × {height} px', { width: selection.width, height: selection.height }) : ''}</span>
            <span className="strip-error" id="crop-error" data-testid="crop-error" aria-live="polite">{cropError}</span>
            <span className="strip-end strip-actions">
              <button className="button primary" disabled={busy || Boolean(dragRef.current)} onClick={() => applyCrop({ ...cropInputs, x: document.crop.x + cropInputs.x, y: document.crop.y + cropInputs.y })}><Crop size={16} />{t('应用裁剪')}</button>
              <button className="button secondary restore-crop" disabled={busy || (document.crop.x === 0 && document.crop.y === 0 && document.crop.width === document.width && document.crop.height === document.height)} onClick={restoreCrop}>{t('恢复原图范围')}</button>
            </span>
          </> : selectedIds.length > 1 ? <>
            <span className="strip-tag" role="status" aria-label={t('标注选择状态')}>{t('已选择 {count} 个标注', { count: selectedIds.length })}</span>
            {document.annotations.some(a => selectedIds.includes(a.id) && a.type === 'redact') && <span className="strip-hint">{t('打码隐私')}<InfoTip label={t('打码隐私说明')}>{t('整体变换或删除打码会显露原图，请确认隐私范围。')}</InfoTip></span>}
            <div className="object-moves strip-moves">{([
              { label: '左移', aria: '左移选中标注', x: -1, y: 0 }, { label: '上移', aria: '上移选中标注', x: 0, y: -1 },
              { label: '下移', aria: '下移选中标注', x: 0, y: 1 }, { label: '右移', aria: '右移选中标注', x: 1, y: 0 },
            ] as const).map(item => <button key={item.label} aria-label={t(item.aria)} disabled={busy || Boolean(moveDraft)} onClick={() => moveAnnotation(item.x, item.y)}>{t(item.label)}</button>)}</div>
            <button className="button secondary" disabled={busy || Boolean(moveDraft)} onClick={removeSelectedAnnotations}>{t('删除选中标注')}</button>
            <button className="button secondary" disabled={busy} onClick={() => { cancelDrag(); setSelectedIds([]); }}>{t('清除选择')}</button>
          </> : selectedAnnotation && selectedBounds ? <>
            {selectedAnnotation.type !== 'redact' && selectedAnnotation.type !== 'spotlight'
              ? <AnnotationStyleControls compact key={selectedAnnotation.id} annotation={selectedAnnotation} disabled={busy || Boolean(moveDraft)} apply={applyAnnotation} applyArrowStyle={applyArrowStyle} />
              : <span className="strip-hint">{t('选中对象的旋转、尺寸、图层顺序与删除在右侧属性面板。')}</span>}
            {selectedAnnotation.type === 'text' && !textEdit && <button className="button secondary" disabled={busy || Boolean(moveDraft)} onClick={() => startTextEdit(selectedAnnotation, true)}>{t('编辑画布文字')}</button>}
            {textEdit && <span className="strip-hint">{t('画布文字编辑')}<InfoTip label={t('画布文字编辑说明')}>{t('正在画布中编辑文字。Enter 换行，点击外部或 ⌘ / Ctrl Enter 完成，Esc 取消；清空已有文字后完成会删除该标注，可撤销。')}</InfoTip></span>}
            {(selectedAnnotation.type === 'redact' || selectedAnnotation.type === 'spotlight') && <button className="button secondary" onClick={() => setInspectorOpen(true)}>{t('打开属性面板')}</button>}
          </> : tool === 'select' ? <>
            <span className="strip-tag">{t('画布')}</span>
            <span className="strip-hint">{document.imageStack || document.imageLayers ? t('点击图片选中，拖动图片移动，拖动四角等比缩放。') : t('点选标注进行编辑，或从左侧选择工具开始绘制。')}</span>
          </> : <>
            {tool === 'redact' ? <>
              <RedactionFields mode={redactionMode} strength={redactionStrength} setMode={setRedactionMode} setStrength={setRedactionStrength} disabled={busy} />
              <button className="button secondary" aria-label={t('自动打码敏感信息')} title={t('自动打码敏感信息')} disabled={busy || !image} onClick={() => void autoRedact()}><ShieldCheck size={15} />{t('自动打码')}</button>
            </> : <>
              <ColorControl compact key={`${capture?.id}:${tool}`} label={tool === 'highlight' ? t('荧光笔颜色') : t('标注颜色')} value={tool === 'counter' ? counterColor : drawingColor} disabled={busy} change={tool === 'counter' ? setCounterColor : changeDrawingColor} />
              {tool !== 'highlight' && <span className="compact-style-divider" aria-hidden="true" />}
              {tool === 'highlight' ? null : tool === 'counter'
                ? <label className="strip-number">{t('计数直径')}<input aria-label={t('计数直径')} type="number" min={16} max={320} value={Number.isNaN(counterSize) ? '' : counterSize} disabled={busy} onChange={e => setCounterSize(e.target.valueAsNumber)} /><span>px</span></label>
                : tool === 'text'
                  ? <label className="strip-number">{t('字号')}<input aria-label={t('文字大小')} type="number" min={16} max={320} step="any" value={Number.isNaN(newTextStyle.fontSize) ? '' : newTextStyle.fontSize} disabled={busy} onChange={event => setTextStyle({ ...newTextStyle, fontSize: event.target.valueAsNumber })} /><span>px</span></label>
                  : <div className="stroke-adjust" role="group" aria-label={t('粗细')}>
                      <button type="button" disabled={busy || stroke <= 2} aria-label={t('减小粗细')} title={t('减小粗细')} onClick={() => setStroke(stroke - 1)}><Minus size={14} /></button>
                      <label title={t('线条粗细')}>
                        <svg viewBox="0 0 100 12" aria-hidden="true"><path d="M2 5 L95 1 Q101 6 95 11 L2 7Z" fill="currentColor" /></svg>
                        <input aria-label={t('线条粗细')} type="range" min="2" max="12" value={stroke} disabled={busy} onChange={event => setStroke(event.target.valueAsNumber)} />
                      </label>
                      <button type="button" disabled={busy || stroke >= 12} aria-label={t('增加粗细')} title={t('增加粗细')} onClick={() => setStroke(stroke + 1)}><Plus size={14} /></button>
                      <span>{stroke} px</span>
                    </div>}
              {(tool === 'rectangle' || tool === 'ellipse') && <label className="quick-setting strip-check"><input type="checkbox" aria-label={t('实心填充')} checked={shapeFilled} disabled={busy || Boolean(draft)} onChange={event => setShapeFilled(event.target.checked)} /><span className="compact-accessible-text">{t('实心填充')}</span></label>}
              {tool === 'rectangle' && <CornerRadiusField value={cornerRadius} disabled={busy || Boolean(draft)} change={setCornerRadius} />}
              {(tool === 'rectangle' || tool === 'ellipse' || tool === 'line' || tool === 'arrow') && <LineStyleSelector value={lineStyle} disabled={busy || Boolean(draft)} change={setLineStyle} />}
              {tool === 'arrow' && <ArrowStyleField compact value={arrowStyle} disabled={busy || Boolean(draft)} change={setNewArrowStyle} />}
              {tool === 'text' && <TextVisualField compact value={textVisual} disabled={busy || Boolean(textEdit)} change={setTextVisual} />}
              {tool === 'freehand' && <label className="quick-setting strip-check" htmlFor="pencil-smoothing"><input id="pencil-smoothing" type="checkbox" checked={freehandSmoothing} disabled={busy || Boolean(draft)} onChange={event => setFreehandSmoothing(event.target.checked)} />{t('画笔自动平滑')}</label>}
            </>}
          </>}
          {!layoutMode && tool !== 'crop' && (tool === 'spotlight' || selectedAnnotation?.type === 'spotlight' || document.annotations.some(a => a.type === 'spotlight')) && <SpotlightFields key={`spotlight:${capture?.id}`} value={document.spotlightOpacity} disabled={busy || Boolean(moveDraft)} apply={opacity => {
            if (!timeline) return;
            try { setTimeline(commit(timeline, setSpotlightOpacity(document, opacity))); setNotice(undefined); }
            catch (error) { setNotice({ type: 'error', text: errorMessage(error) }); }
          }} />}
        </div>}
        <div className="editor-body">
          {editorMode === 'annotate' && <nav className="editor-drawing-tools" aria-label={t('标注工具')}>
            {tools.filter(item => item.id !== 'crop').flatMap(item => {
              const variants = item.id === 'rectangle' ? [false, true] : [false];
              return variants.map(filled => {
                const label = filled ? t('填充矩形') : t(item.label);
                const active = !layoutMode && tool === item.id && (item.id !== 'rectangle' || filled === shapeFilled);
                return <button key={filled ? 'filled' : item.id} type="button" aria-label={label}
                  title={filled ? label : `${label} (${item.key})`} aria-pressed={active} disabled={busy}
                  onClick={() => {
                    if (item.id === 'rectangle') setShapeFilled(filled);
                    selectTool(item.id);
                  }}>
                  <item.icon size={18} weight={filled ? 'fill' : 'regular'} />
                  <span>{label}</span>
                  {!filled && <kbd>{item.key}</kbd>}
                </button>;
              });
            })}
          </nav>}
          <div className="canvas-column">
            {draggingImages && !replacingImage && <div className="canvas-drop-hint" role="status" aria-label={t('画布图片拖入提示')}><ImageSquare size={20} aria-hidden="true" /><span>{t('松手将图片放到此处，随后可移动、缩放和旋转')}</span></div>}
            <div className={`canvas-stage${document.imageStack ? ' image-stack-stage' : ''}${document.imageLayers ? ' image-layout-stage' : ''}${isZoomOverflow ? ' zoom-overflow' : ''}${draggingImages && !replacingImage ? ' image-drop-active' : ''}`} ref={stageRef}
              onDragEnter={event => {
                if (replacingImage) return;
                if (!busy && !dragRef.current && isImageDrag(event.dataTransfer)) { imageDragDepth.current++; setDraggingImages(true); }
              }}
              onDragLeave={() => {
                if (replacingImage) return;
                imageDragDepth.current = Math.max(0, imageDragDepth.current - 1); if (!imageDragDepth.current) setDraggingImages(false);
              }}
              onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = busy || dragRef.current || !isImageDrag(event.dataTransfer) ? 'none' : 'copy'; }}
              onDrop={event => replacingImage ? dropReplacement(event) : dropImages(event, true)}
              onPointerDown={e => {
                if (e.target !== stageRef.current || !isZoomOverflow) return;
                e.preventDefault();
                stageRef.current.setPointerCapture(e.pointerId);
                panRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, scrollLeft: stageRef.current.scrollLeft, scrollTop: stageRef.current.scrollTop };
              }}
              onPointerMoveCapture={e => {
                if (!panRef.current || panRef.current.pointerId !== e.pointerId || !stageRef.current) return;
                stageRef.current.scrollLeft = panRef.current.scrollLeft - (e.clientX - panRef.current.x);
                stageRef.current.scrollTop = panRef.current.scrollTop - (e.clientY - panRef.current.y);
              }}
              onPointerUpCapture={e => { if (panRef.current?.pointerId === e.pointerId) panRef.current = null; }}
              onPointerCancelCapture={e => { if (panRef.current?.pointerId === e.pointerId) panRef.current = null; }}>
              <div className="canvas-surface" style={{ width: layout.width * scale, height: layout.height * scale }}>
                <canvas ref={canvasRef} aria-label={t('截图编辑画布')} tabIndex={0} style={{ width: '100%', height: '100%', pointerEvents: editorMode === 'mockup' ? 'none' : undefined, cursor: busy ? 'default' : moveDraft || imageDraft ? 'grabbing' : hoveredAnnotation && (layoutMode || tool !== 'crop') ? 'grab' : layoutMode || tool === 'select' ? 'default' : tool === 'text' ? 'text' : undefined }}
                  onContextMenu={event => {
                    if (busy || layoutMode || tool === 'crop') return;
                    event.preventDefault();
                    const location = point(event as unknown as Parameters<typeof point>[0]);
                    const hit = location ? hitTestAnnotations(document.annotations, location, 6 / scale, measureText) : undefined;
                    if (hit && !['redact', 'spotlight'].includes(hit.type)) {
                      selectAnnotation(hit.id, false);
                      setContextMenu({ x: event.clientX, y: event.clientY, annotationId: hit.id });
                    } else { setContextMenu(null); }
                  }}
                  onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerLeave={() => setHoveredAnnotation(false)} onPointerUp={pointerUp} onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag}
                  onDoubleClick={event => {
                    if (busy || layoutMode || tool === 'crop') return;
                    const location = point(event);
                    const selected = location ? hitTestAnnotations(document.annotations, location, 6 / scale, measureText) : undefined;
                    if (selected?.type === 'text') { event.preventDefault(); startTextEdit(selected, true); }
                  }} />
                <div className="canvas-overlays" style={{ transform: `scale(${document.flip?.horizontal ? -1 : 1}, ${document.flip?.vertical ? -1 : 1})` }}>
                {textEdit && inlineAnnotation && inlineBounds && <InlineTextEditor key={inlineAnnotation.id} id={inlineAnnotation.id} value={textEdit.value} existing={textEdit.existing} inputRef={textInputRef}
                  style={{ left: (inlineAnnotation.x + inlineInset - document.crop.x + layout.insetX) * scale, top: (inlineAnnotation.y + inlineInset - document.crop.y + layout.insetY) * scale,
                    width: Math.max(100, (inlineBounds.width - inlineInset * 2 + 24) * scale), height: Math.max(28, (inlineBounds.height - inlineInset * 2 + annotationFontSize(inlineAnnotation.stroke) * 0.3) * scale),
                    font: annotationFont(annotationFontSize(inlineAnnotation.stroke) * scale, inlineAnnotation.textVisual), lineHeight: '1.3', caretColor: inlineAnnotation.color,
                    transform: `rotate(${inlineAnnotation.rotation ?? 0}deg)`, transformOrigin: `${(inlineBounds.width / 2 - inlineInset) * scale}px ${(inlineBounds.height / 2 - inlineInset) * scale}px` }}
                  change={value => changeText(value, inlineAnnotation.id)}
                  compose={composing => { const session = textEditRef.current; if (session?.annotation.id === inlineAnnotation.id) textEditRef.current = { ...session, composing }; }}
                  finish={() => { finishInlineText(inlineAnnotation.id); }} cancel={() => { cancelTextEdit(inlineAnnotation.id); canvasRef.current?.focus(); }}
                  save={project => { void (project ? saveProject() : saveImage()); }} />}
                {imageDraft && dragRef.current?.image?.action === 'move' && <>
                  {alignment.x !== undefined && <span className="image-alignment vertical" style={{ left: (alignment.x + layout.insetX) * scale }} />}
                  {alignment.y !== undefined && <span className="image-alignment horizontal" style={{ top: (alignment.y + layout.insetY) * scale }} />}
                </>}
                {layoutMode && selectedImage && <div className="image-layer-transform" data-testid="image-layer-selection"
                  style={{ left: (selectedImage.x - document.crop.x + layout.insetX) * scale, top: (selectedImage.y - document.crop.y + layout.insetY) * scale,
                    width: selectedImage.width * selectedImage.scale * scale, height: selectedImage.height * selectedImage.scale * scale, transform: `rotate(${selectedImage.rotation}deg)` }}>
                  {([['nw', '左上角缩放图片'], ['ne', '右上角缩放图片'], ['sw', '左下角缩放图片'], ['se', '图片缩放控制点']] as const).map(([corner, label]) =>
                    <button key={corner} className={`object-resize-handle ${corner}`} aria-label={t(label)} title={t('拖动等比缩放；方向键调整 1%（Shift：10%）')}
                      style={{ left: corner.endsWith('e') ? '100%' : 0, top: corner.startsWith('s') ? '100%' : 0 }} disabled={busy || !imageAssetsReady}
                      onPointerDown={event => imageHandleDown(event, 'scale', corner)} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag} onKeyDown={event => imageHandleKey(event, 'scale')} />)}
                  <button className="object-resize-handle object-rotation-handle" aria-label={t('图片旋转控制点')} title={t('拖动旋转；Shift 吸附 15°；方向键 1°（Shift：15°）')}
                    style={{ left: '50%', top: -18 }} disabled={busy || !imageAssetsReady}
                    onPointerDown={event => imageHandleDown(event, 'rotate')} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag} onKeyDown={event => imageHandleKey(event, 'rotate')} />
                </div>}
                {!layoutMode && selection && tool === 'crop' && <div className="crop-selection" data-testid="crop-selection" style={{ left: (selection.x - document.crop.x + layout.insetX) * scale, top: (selection.y - document.crop.y + layout.insetY) * scale, width: selection.width * scale, height: selection.height * scale }} />}
                {!layoutMode && tool !== 'crop' && pathNodes[selectedNode] && <button className="object-resize-handle" aria-label={selectedAnnotation?.arrowStyle === 'curve' && selectedNode === 2 ? t('曲线弯曲控制点') : t('路径节点控制点')} title={t('拖动或方向键移动当前节点')}
                  style={{ zIndex: 1, left: (pathNodes[selectedNode].x - document.crop.x + layout.insetX) * scale, top: (pathNodes[selectedNode].y - document.crop.y + layout.insetY) * scale }}
                  disabled={busy} onPointerDown={event => {
                    const start = point(event, true);if (!start || !selectedAnnotation || busy || event.button !== 0) return;
                    event.preventDefault();event.currentTarget.focus();event.currentTarget.setPointerCapture(event.pointerId);
                    dragRef.current = { start, current: start, bounds: canvasBox()!, annotation: selectedAnnotation, node: selectedNode };
                  }} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag}
                  onKeyDown={event => {
                    const offsets: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
                    const delta = offsets[event.key];if (!delta || event.metaKey || event.ctrlKey || event.altKey) return;
                    event.preventDefault();event.stopPropagation();const node = pathNodes[selectedNode], step = event.shiftKey ? 10 : 1;
                    const movement = documentVector(delta, document);
                    applyNode('edit', { x: node.x + movement.x * step, y: node.y + movement.y * step });
                  }} />}
                {!layoutMode && selectedBounds && tool !== 'crop' && <div className="object-selection-clip" style={{ left: layout.insetX * scale, top: layout.insetY * scale, width: document.crop.width * scale, height: document.crop.height * scale }}>
                  <div className="object-transform" style={{ left: (selectedBounds.x - document.crop.x) * scale, top: (selectedBounds.y - document.crop.y) * scale, width: selectedBounds.width * scale, height: selectedBounds.height * scale, transform: `rotate(${previewAnnotation?.rotation ?? 0}deg)` }}>
                  <div className="object-selection" aria-hidden="true" data-testid="annotation-selection" style={{ left: -4, top: -4, width: selectedBounds.width * scale + 8, height: selectedBounds.height * scale + 8 }} />
                  {selectedAnnotation && handles.filter(handle => selectedBounds.width && selectedBounds.height || (selectedAnnotation.type === 'arrow' || selectedAnnotation.type === 'line' || selectedAnnotation.type === 'freehand') && (selectedBounds.width || selectedBounds.height) && (handle.id === 'nw' || handle.id === 'se')).map(handle => <button
                    key={handle.id} className={`object-resize-handle ${handle.id}`} aria-label={resizeLabel(handle.id)} title={t('{handle}；方向键调整，Shift 移动 10 px', { handle: resizeLabel(handle.id) })}
                    disabled={busy} style={{ left: (handle.id.endsWith('e') ? selectedBounds.width : 0) * scale, top: (handle.id.startsWith('s') ? selectedBounds.height : 0) * scale }}
                    onPointerDown={event => resizeDown(event, handle.id)} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag}
                    onKeyDown={event => resizeKey(event, handle.id)} />)}
                  {selectedAnnotation && <button className="object-resize-handle object-rotation-handle" aria-label={t('旋转控制点')} title={t('拖动旋转；Shift 吸附 15°；方向键调整角度')}
                    disabled={busy} style={{ left: selectedBounds.width * scale / 2, top: -18 }}
                    onPointerDown={rotationDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag} onKeyDown={rotationKey} />}
                  </div>
                </div>}
                </div>
                {blankCanvas && editorMode === 'annotate' && !textEdit && !document.annotations.length && <p className="canvas-blank-hint" aria-hidden="true"><ChalkboardSimple size={15} weight="light" /><span>{t('纯白画布：直接落笔画，按 T 写字')}</span></p>}
              </div>
              {!image && <span className="canvas-loading">{t('正在加载图片…')}</span>}
              {replacingImage && <button type="button" className={`replace-dropzone${replaceDropReady ? ' drop-ready' : ''}`} aria-label={t('替换图片拖放区')}
                onClick={() => void pickReplacement()}
                onDragEnter={event => { event.preventDefault(); event.stopPropagation(); replaceDragDepth.current++; setReplaceDropReady(true); }}
                onDragOver={event => { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy'; }}
                onDragLeave={event => { event.stopPropagation(); replaceDragDepth.current = Math.max(0, replaceDragDepth.current - 1); if (!replaceDragDepth.current) setReplaceDropReady(false); }}
                onDrop={dropReplacement}>
                <Images size={46} weight="fill" aria-hidden="true" className="replace-dropzone-icon" />
                <strong>{t('将图片拖到这里')}</strong>
                <span>{t('或点击选择本地图片替换当前图片，标注会保留')}</span>
                <span className="replace-formats" aria-hidden="true">{['PNG', 'JPG', 'WEBP'].map(name => <span key={name}>{name}</span>)}</span>
                <small>{t('按 Esc 取消')}</small>
              </button>}
            </div>
          </div>
          <aside key={bgPanelOpen ? `background:${capture?.id}` : layoutMode ? `layout:${capture?.id}` : `properties:${capture?.id}`} className={`inspector${inspectorOpen && editorMode !== 'preview' ? '' : ' inspector--collapsed'}`} aria-label={t('图片属性面板')}>
            {bgPanelOpen && <div className="inspector-bg-heading">
              <h2 className="inspector-bg-context" aria-label={editorMode === 'mockup' ? t('样机调整') : t('背景与留白')}>{editorMode === 'mockup' ? t('样机展示') : t('背景')}</h2>
              <button className="inspector-close" aria-label={t('关闭背景面板')} onClick={() => setBgPanelOpen(false)}><X size={15} /></button>
            </div>}
            {!bgPanelOpen && <div className="inspector-heading">
              <SidebarSimple size={16} />
              <h2>{bgPanelOpen ? t('背景与留白') : layoutMode ? t('图片布局') : t('属性')}</h2>
              <button className="inspector-close" aria-label={t('关闭属性面板')} onClick={() => { setBgPanelOpen(false); setInspectorOpen(false); }}><X size={15} /></button>
            </div>}
            {bgPanelOpen && document ? editorMode === 'mockup' ? <>
              <MockupControls value={document.mockup} disabled={busy} apply={applyMockupStyle} />
              <details className="inspector-disclosure mockup-appearance">
                <summary>{t('背景与外观')}</summary>
                <FrameControls key={`mockup-frame:${capture?.id}`} value={document.frame} crop={document.crop} imageComposition disabled={busy} apply={applyFrame} preview={document.source} />
              </details>
            </> : <FrameControls key={`frame:${capture?.id}`} value={document.frame} crop={document.crop} imageComposition disabled={busy} apply={applyFrame} preview={document.source} /> : <>
              {layoutMode && document.imageLayers ? <ImageLayoutControls layers={document.imageLayers} selected={selectedImage} disabled={busy || Boolean(imageDraft) || !imageAssetsReady}
                select={id => { cancelDrag(); setSelectedImageId(id); }} apply={applyImagePose} order={orderImage} move={moveImage} orientation={flipOrientation} /> : <>
                {tool !== 'crop' && (tool === 'select' || selectedIds.length > 0) ? selectedIds.length > 1 ? <section aria-label={t('多选标注属性')}>
                  <GroupTransformControls disabled={busy || Boolean(moveDraft)} apply={applyGroup} />
                </section> : selectedAnnotation && selectedBounds ? <>
                  <AnnotationControls annotation={selectedAnnotation} bounds={resizeBounds(selectedAnnotation, measureText)} order={{ index: ordinaryLayers.findIndex(a => a.id === selectedId), count: ordinaryLayers.length }} disabled={busy || Boolean(moveDraft)} apply={applyAnnotation} resize={applySize} rotate={applyRotation} reorder={orderAnnotation} move={moveAnnotation} remove={() => removeAnnotation(selectedAnnotation.id)} orientation={flipOrientation} />
                  {selectedAnnotation.type === 'highlight' && <HighlightHeightControls key={`${capture?.id}:${selectedAnnotation.id}`} document={document} annotationId={selectedAnnotation.id} disabled={busy || Boolean(moveDraft)} onBusy={setBusy}
                    sample={sample => {
                      if (!image) throw new Error(t('图片尚未就绪，请稍候'));
                      const output = window.document.createElement('canvas');
                      try {
                        renderDocument(output, image, sample, undefined, undefined, undefined, false);
                        const png = output.toDataURL('image/png');
                        if (!png.startsWith('data:image/png;base64,')) throw new Error(t('文字匹配图片编码失败'));
                        return png;
                      } finally { output.width = 0; output.height = 0; }
                    }}
                    apply={(expected, annotation) => {
                      if (timelineRef.current?.present !== expected) throw new Error(t('图片已改变，本次匹配未应用，请重新识别'));
                      replaceAnnotation(annotation);
                    }} />}
                </> : <div className="inspector-empty"><strong>{t('画布')}</strong><p>{t('点选标注进行编辑，或从左侧选择工具开始绘制。')}</p></div> : null}
                {selectedAnnotation?.type === 'text'
                  ? <details className="inspector-disclosure" open><summary><TextAa size={15} aria-hidden="true" />{t('文字样式预设')}</summary><TextPresetControls selected value={{ color: selectedAnnotation.color, fontSize: annotationFontSize(selectedAnnotation.stroke) }} disabled={busy || Boolean(moveDraft)} apply={style => applyAnnotation({ color: style.color, fontSize: style.fontSize })} /></details>
                  : tool === 'text' ? <details className="inspector-disclosure" open><summary><TextAa size={15} aria-hidden="true" />{t('文字样式预设')}</summary><TextPresetControls value={newTextStyle} disabled={busy || Boolean(textEdit)} apply={setTextStyle} /></details> : null}
                {!layoutMode && tool !== 'crop' && selectedAnnotation && pathNodes.length > 0 && <PathNodeControls annotation={selectedAnnotation} index={selectedNode} select={setNodeIndex} disabled={busy || Boolean(moveDraft)} apply={point => applyNode('edit', point)} insert={() => applyNode('insert')} remove={() => applyNode('remove')} />}
                {selectedAnnotation && (selectedAnnotation.type === 'rectangle' || selectedAnnotation.type === 'ellipse') &&
                  <label className="quick-setting"><input aria-label={t('对象实心填充')} type="checkbox" checked={selectedAnnotation.filled ?? false} disabled={busy || Boolean(moveDraft)} onChange={event => applyAnnotation({ filled: event.target.checked })} />{t('对象实心填充')}</label>}
              </>}
              {document.imageStack && <section className="image-stack-controls" aria-label={t('拼接图片')}>
                <h2>{t('拼接图片 · {count} 张', { count: document.imageStack.length })}</h2>
                <ol>{document.imageStack.map((item, index) => <li key={item.id}>
                  <span title={item.name}>{index + 1}. {item.name === originalImageName ? t(originalImageName) : item.name}<small>{item.width} × {item.height} px</small></span>
                  <button className="resize-stack-item" aria-label={t('调整图片 {index} 大小', { index: index + 1 })} title={t('进入图片布局，拖动角点或输入缩放比例')} disabled={busy || !image} onClick={() => void toggleImageLayout(item.id)}><CornersOut size={14} />{t('调整大小')}</button>
                  <button aria-label={t('上移图片 {index}', { index: index + 1 })} disabled={busy || !image || index === 0} onClick={() => void moveStackImage(item.id, -1)}>{t('上移')}</button>
                  <button aria-label={t('下移图片 {index}', { index: index + 1 })} disabled={busy || !image || index === document.imageStack!.length - 1} onClick={() => void moveStackImage(item.id, 1)}>{t('下移')}</button>
                </li>)}</ol>
              </section>}
              <section className="frame-controls document-flip-controls" aria-label={t('成图翻转')}>
                <h2>{t('成图翻转')}</h2>
                <div className="object-moves">
                  <button aria-label={t('水平翻转成图')} aria-pressed={document.flip?.horizontal ?? false} disabled={busy || Boolean(moveDraft) || Boolean(imageDraft) || Boolean(textEdit)} onClick={() => flipImage('horizontal')}><FlipHorizontal size={17} aria-hidden="true" />{t('水平翻转')}</button>
                  <button aria-label={t('垂直翻转成图')} aria-pressed={document.flip?.vertical ?? false} disabled={busy || Boolean(moveDraft) || Boolean(imageDraft) || Boolean(textEdit)} onClick={() => flipImage('vertical')}><FlipVertical size={17} aria-hidden="true" />{t('垂直翻转')}</button>
                </div>
              </section>
              <details className="inspector-disclosure" open>
                <summary><FloppyDisk size={15} aria-hidden="true" /><h2 aria-label={t('文件导出')}>{t('导出设置')}</h2></summary>
                <ImageExportControls key={`export:${capture?.id}`} value={imageExport} natural={layout} disabled={busy} attempt={exportAttempt} change={setImageExport} />
              </details>
              {document.annotations.length > 0 && <details className="inspector-disclosure" open>
                <summary><Stack size={15} aria-hidden="true" />{t('图层 · {count}', { count: document.annotations.length })}</summary>
                <section className="annotation-layers" aria-label={t('已有标注')}>
                  <button className="button secondary full" disabled={busy} onClick={selectAllAnnotations}>{t('全选标注')}</button>
                  <ol>{document.annotations.map((item, index) => {
                    const tool = tools.find(candidate => candidate.id === item.type);
                    const LayerIcon = tool?.icon ?? Stack;
                    return <li key={item.id}>
                      <input type="checkbox" aria-label={t('多选标注 {index}', { index: index + 1 })} checked={selectedIds.includes(item.id)} disabled={busy} onChange={() => selectAnnotation(item.id, true)} />
                      <button className="annotation-select" aria-label={t('选择标注 {index}', { index: index + 1 })} aria-pressed={selectedIds.includes(item.id)} disabled={busy} onClick={event => selectAnnotation(item.id, event.shiftKey)}>
                        <LayerIcon size={15} aria-hidden="true" />
                        <span>{index + 1}. {t(tool?.label ?? item.type)}{item.type === 'redact' ? ` · ${t('隐私层')}` : ''}</span>
                      </button>
                      <button aria-label={t('删除标注 {index}', { index: index + 1 })} disabled={busy} onClick={() => removeAnnotation(item.id)}><Trash size={14} /></button>
                    </li>;
                  })}</ol>
                </section>
              </details>}
            </>}
          </aside>
        </div>
        {editorMode === 'mockup' && <MockupPresetStrip value={document.mockup} disabled={busy} apply={applyMockupPreset} />}
        <footer className={`editor-footer editor-bottombar image-append-zone${appendingImages ? ' image-append-active' : ''}`} role="region" aria-label={t('图片追加区域')}
          onDragEnter={event => { if (!busy && !dragRef.current && isImageDrag(event.dataTransfer)) { appendDragDepth.current++; setAppendingImages(true); } }}
          onDragLeave={() => { appendDragDepth.current = Math.max(0, appendDragDepth.current - 1); if (!appendDragDepth.current) setAppendingImages(false); }}
          onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = busy || dragRef.current || !isImageDrag(event.dataTransfer) ? 'none' : 'copy'; }}
          onDrop={event => dropImages(event, false)}
        >
          <div className="editor-bottom-left">
            <details className="editor-zoom-menu">
              <summary aria-label={t('画布缩放')} title={t('画布缩放')}>
                <CaretDown size={11} weight="bold" aria-hidden="true" />
                <span className="zoom-level" aria-live="polite">{Math.round(scale * 100)}%</span>
              </summary>
              <div className="editor-zoom-options">
                <button aria-label={t('适合窗口')} onClick={event => { setManualScale(undefined); event.currentTarget.closest('details')?.removeAttribute('open'); }}>{t('适合窗口')}</button>
                {[50, 100, 150, 200, 400].map(percent => <button key={percent} aria-label={t('缩放至 {percent}%', { percent })} onClick={event => { setManualScale(percent / 100); event.currentTarget.closest('details')?.removeAttribute('open'); }}>{percent}%</button>)}
              </div>
            </details>
            <span className="zoom-controls compact-zoom-controls" role="group" aria-label={t('画布缩放')}>
              <button aria-label={t('缩小')} title={t('缩小（⌘ -）')} disabled={scale <= minimumScale} onClick={zoomOut}><Minus size={15} /></button>
              <input className="canvas-zoom-slider" aria-label={t('画布缩放比例')} type="range" min={minimumScale * 100} max={400} step="any" value={scale * 100} aria-valuetext={`${Math.round(scale * 100)}%`} onChange={event => setManualScale(event.target.valueAsNumber / 100)} />
              <button aria-label={t('放大')} title={t('放大（⌘ =）')} disabled={scale >= 4} onClick={zoomIn}><Plus size={15} /></button>
              <button aria-label={t('适合')} title={t('重置缩放（⌘ 0）')} disabled={manualScale === undefined} onClick={() => setManualScale(undefined)}><CornersOut size={16} /><span>{t('适合')}</span></button>
            </span>
            <button type="button" className="append-shortcut" title={t('拖入图片或点击纵向拼接')} disabled={busy || !image || (document.imageLayers?.length ?? document.imageStack?.length ?? 1) >= 20} onClick={() => void appendImages()}>
              <Rows size={16} /><span>{t('纵向拼接')}</span>
            </button>
          </div>
          <div className="editor-mode-toggle" role="group" aria-label={t('编辑模式')}>
            <button aria-label={t('标注模式')} aria-pressed={editorMode === 'annotate'} onClick={() => changeEditorMode('annotate')}><PencilSimple size={13} /><span>{t('标注')}</span></button>
            <button aria-label={t('样机展示模式')} aria-pressed={editorMode === 'mockup'} onClick={() => changeEditorMode('mockup')}><Cube size={13} /><span>{t('样机展示')}</span></button>
            <button aria-label={t('预览模式')} aria-pressed={editorMode === 'preview'} onClick={() => changeEditorMode('preview')}><Eye size={13} /><span>{t('预览')}</span></button>
          </div>
          <div className="editor-bottom-actions">
            <button className="drag-to-app" type="button" draggable={Boolean(image) && !busy && editorMode !== 'preview'} disabled={!image || busy || editorMode === 'preview'}
              aria-label={t('拖到应用')} title={t('将成图直接拖到其他应用')} onDragStart={beginDragToApp}>
              <HandGrabbing size={16} /><span>{t('拖到应用')}</span>
            </button>
            <button aria-label={t('替换图片')} aria-pressed={replacingImage} title={document.imageLayers || document.imageStack ? t('拼接或自由布局的画布暂不支持整体替换') : replacingImage ? t('再次点击取消替换') : t('在画布上拖入或选择另一张图片，标注保留')} disabled={busy || !image || Boolean(document.imageLayers || document.imageStack)} onClick={() => replacingImage ? setReplacingImage(false) : beginImageReplace()}><Images size={17} /></button>
            <button aria-label={t('复制成图')} title={t('复制图片 (⌘C)')} disabled={busy || !image} onClick={() => void copyImage()}><Copy size={17} /></button>
            <button className="bottom-danger" aria-label={t('删除当前图片')} title={history.some(item => item.id === capture?.id) ? t('删除原始图片') : t('关闭当前编辑')} disabled={busy || !image} onClick={() => void deleteCurrentImage()}><Trash size={17} /></button>
          </div>
          {appendingImages && <div className="editor-append-indicator" role="status"><ArrowsDownUp size={14} aria-hidden="true" />{t('松手纵向拼到下方 · 可继续拖入多张')}</div>}
          <span className="editor-accessible-status" aria-hidden="true">{busy ? t('正在处理…') : textEdit ? t('直接输入文字 · Enter 换行 · 点击外部完成 · Esc 取消') : layoutMode ? t('图片布局 · 拖动移动 · 角点缩放 · 圆点旋转 · Esc 取消') : tool === 'crop' ? t('拖动选择区域，再点击应用裁剪') : selectedIds.length > 1 ? t('已选 {count} 项 · 整体移动 · Esc 取消 · Delete 删除', { count: selectedIds.length }) : selectedAnnotation ? t('拖动移动 · 角点缩放 · 双击文字编辑 · Esc 取消 · Delete 删除') : tool === 'select' ? t('点击线条或从列表选择标注') : tool === 'text' ? t('点击空白处输入文字 · 双击文字编辑 · 已有标注可拖动') : t('空白处绘制 · 已有标注可直接拖动')}</span>
          <span className="editor-accessible-status" aria-hidden="true">{imageExport.format === 'png' && imageExport.width === undefined ? t('PNG · 原始像素导出') : t('{label} · 文件导出设置', { label: exportLabel })}</span>
        </footer>
      </section>}
    </main>

    {contextMenu && (() => {
      const ann = document?.annotations.find(a => a.id === contextMenu.annotationId);
      if (!ann || !document) return null;
      const idx = ordinaryLayers.findIndex(a => a.id === contextMenu.annotationId);
      const count = ordinaryLayers.length;
      const isFixed = ann.type === 'redact' || ann.type === 'spotlight';
      return <div className="context-menu" style={{ left: contextMenu.x, top: contextMenu.y }} onPointerDown={e => e.stopPropagation()}>
        <button className="context-menu-item" disabled={isFixed || idx === count - 1} onClick={() => { orderAnnotation('up'); setContextMenu(null); }}>{t('上移一层')}</button>
        <button className="context-menu-item" disabled={isFixed || idx === 0} onClick={() => { orderAnnotation('down'); setContextMenu(null); }}>{t('下移一层')}</button>
        <div className="context-menu-divider" />
        <button className="context-menu-item" disabled={isFixed || idx === count - 1} onClick={() => { orderAnnotation('front'); setContextMenu(null); }}>{t('置顶标注')}</button>
        <button className="context-menu-item" disabled={isFixed || idx === 0} onClick={() => { orderAnnotation('back'); setContextMenu(null); }}>{t('置底标注')}</button>
        <div className="context-menu-divider" />
        <button className="context-menu-item context-menu-danger" onClick={() => { removeAnnotation(ann.id); setContextMenu(null); }}>{t('删除标注')}</button>
      </div>;
    })()}
    {feature === 'codes' && <CodeToolsPanel png={codesPng || undefined} close={() => setFeature(undefined)} />}
    {feature === 'recording' && <RecorderPanel close={() => { setFeature(undefined); setRecordingRequest(undefined); setQuickRecording(undefined); setRecordRequest(undefined); }} openRequest={recordingRequest} onOpenHandled={() => setRecordingRequest(undefined)} recordRequest={recordRequest} onRecordHandled={() => setRecordRequest(undefined)} quickRequest={quickRecording} onQuickHandled={() => setQuickRecording(undefined)} />}
    {feature === 'scroll' && <ScrollPanel close={() => setFeature(undefined)} captured={acceptLongCapture} />}
    {settingsOpen && <SettingsPanel key={settingsTab} close={() => setSettingsOpen(false)} initialTab={settingsTab} historySaved={preferences => { setCaptureOptions(preferences.capture); setCapturePreferencesReady(true); }} recognitionSaved={() => undefined} />}
    <dialog className="source-dialog" ref={dialogRef} aria-labelledby="source-title" onCancel={event => { if (busy) event.preventDefault(); else closeSources(); }}>
      <div className="dialog-header"><div><h2 id="source-title">{t('选择截图来源')}</h2></div><div className="source-header-actions"><button className="icon-button" aria-label={t('刷新来源')} title={t('刷新来源')} onClick={() => void refreshSources()} disabled={busy || sourceState === 'loading'}><ArrowClockwise size={18} /></button><button className="icon-button" aria-label={t('关闭来源选择')} title={t('关闭来源选择')} onClick={closeSources} disabled={busy}><X size={19} /></button></div></div>
      <section className="capture-settings" aria-label={t('截图设置')}>
        <div className="capture-setting-fields"><label title={t('截图延迟')}><Timer size={18} aria-hidden="true" /><select aria-label={t('截图延迟')} value={captureOptions.delaySeconds} disabled={busy || !capturePreferencesReady} onChange={event => setCaptureOptions(value => ({ ...value, delaySeconds: Number(event.target.value) }))}>{[0, 3, 5, 10].map(seconds => <option key={seconds} value={seconds}>{seconds ? t('{seconds} 秒', { seconds }) : t('立即截图')}</option>)}</select></label></div>
        <div className="source-region-tools" role="group" aria-label={t('框选设置')}><span className="source-region-label">{t('框选设置')}</span><label title={t('截图比例')}><Crop size={18} aria-hidden="true" /><select aria-label={t('截图比例')} value={captureOptions.aspect} disabled={busy || !capturePreferencesReady} onChange={event => setCaptureOptions(value => ({ ...value, aspect: event.target.value as CaptureAspect }))}>{captureAspects.map(preset => <option key={preset.value} value={preset.value}>{t(preset.label)}</option>)}</select></label>
          <label className="capture-snap" title={t('吸附窗口边缘')}><Magnet size={18} aria-hidden="true" /><input type="checkbox" aria-label={t('吸附窗口边缘')} checked={captureOptions.snapWindows} disabled={busy || !capturePreferencesReady || !/Mac|Win/.test(navigator.platform)} onChange={event => setCaptureOptions(value => ({ ...value, snapWindows: event.target.checked }))} /></label>
          <div className="feature-actions"><button className="button primary capture-region-action" aria-label={t('框选屏幕区域')} title={t('框选屏幕区域')} disabled={busy} onClick={() => void captureRegion(false, true)}><Scan size={19} /></button><button className="button secondary" aria-label={t('重复上次选区')} title={t('重复上次选区')} disabled={busy || !repeatAvailable} onClick={() => void captureRegion(true, true)}><ArrowCounterClockwise size={19} /></button></div></div>
      </section>
      {sourceState === 'ready' && (sources.length > 4 || sourceQuery) && <div className="capture-source-search"><MagnifyingGlass size={16} aria-hidden="true" /><input ref={sourceSearchRef} type="search" aria-label={t('搜索截图来源')} placeholder={t('搜索截图来源')} value={sourceQuery} disabled={busy} onChange={event => setSourceQuery(event.target.value)} />{sourceQuery && <button className="icon-button" aria-label={t('清除来源搜索')} title={t('清除来源搜索')} onClick={() => { setSourceQuery(''); sourceSearchRef.current?.focus(); }}><X size={15} /></button>}</div>}
      <div data-testid="source-state" data-state={sourceState} onKeyDown={sourceKeyDown}>
        {sourceState === 'loading' && <p className="sources-loading" role="status">{t('正在读取屏幕与窗口…')}</p>}
        {sourceState === 'error' && <div className="source-error" role="alert"><WarningCircle size={20} /><div className="source-error-copy"><strong>{t('无法读取屏幕与窗口')}</strong><p><PermissionSummary error={sourceError} /></p><div className="source-error-actions"><PermissionHelp key={sourceError} error={sourceError} disabled={busy} /><button className="button secondary" onClick={() => void showSources()} disabled={busy}>{t('重新检查')}</button></div></div></div>}
        {sourceState === 'ready' && <>{sourceGroups.filter(group => group.entries.length).map(group => <section key={group.kind} className="capture-source-group" role="group" aria-label={group.kind === 'screen' ? t('屏幕') : t('窗口')}><h3>{group.kind === 'screen' ? <Monitor size={15} /> : <AppWindow size={15} />}{group.kind === 'screen' ? t('屏幕') : t('窗口')}<small aria-hidden="true">{group.entries.length}</small></h3><div className="source-grid">{group.entries.map(source => {
          const kind = source.kind === 'screen' ? t('屏幕') : t('窗口');
          const label = t('截取{kind}：{name}', { kind, name: source.name });
          return <button key={source.id} data-testid="capture-source" aria-label={label} title={label} tabIndex={sourceTabId === source.id ? 0 : -1} disabled={busy} onFocus={() => setSourceSelected(source.id)} onClick={() => void takeCapture(source.id)}><div className="source-preview"><img src={source.thumbnail} alt="" /></div><span>{source.kind === 'window' && source.appIcon ? <img className="source-app-icon" src={source.appIcon} alt="" /> : source.kind === 'screen' ? <Monitor size={16} aria-hidden="true" /> : <AppWindow size={16} aria-hidden="true" />}<strong>{source.name}</strong><small>{kind}</small></span></button>;
        })}</div></section>)}{!visibleSources.length && <p className="source-no-matches" role="status">{t('没有匹配的来源')}</p>}</>}
      </div>
      {busy && <p className="capture-progress" role="status">{t('处理中…')}</p>}
    </dialog>
  </div>;
}
