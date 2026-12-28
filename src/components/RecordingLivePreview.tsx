import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';
import type { RecordingElementLayer, RecordingMask, RecordingProject, RecordingTextLayer, RecordingTimeline, RecordingVideoOverlayLayer } from '../shared/model';
import { drawRecordingAnimationFrame } from '../shared/recording-animation';
import { recordingClipOpacityAt } from '../shared/recording-clip-animation';
import { drawRecordingElementSprite, recordingElementBox } from '../shared/recording-elements';
import { drawRecordingTextSprite, recordingTextSpriteSpec } from '../shared/recording-text';
import {
  moveRecordingCanvasLayer,
  recordingLayerVisualState,
  recordingVideoOverlayBox,
  resizeRecordingElementFromCorner,
  rotateRecordingElementFromPointers,
} from '../shared/recording-live-preview';
import { buildRecordingPreviewZoom, recordingCompositionLayout, recordingPreviewZoom } from '../shared/recording-composition';
import type { RecordingPreviewZoom } from '../shared/recording-composition';
import { applyFrameShadow, drawBlurredBackground, drawFrameBackground } from '../shared/frame-background';
import { recordingOutputTime, timelineSourceTime } from '../shared/recording-timeline';
import type { RecordingCanvasPoint, RecordingElementCorner } from '../shared/recording-live-preview';
import { t } from '../shared/messages';
import { recordingPostSize } from '../shared/recording-post';
import { activeRecordingPicture, recordingBeautySettings, recordingKeyingSettings, recordingPictureMaskRgba, recordingTransformPlacement } from '../shared/recording-picture';

type LayerKind = 'text' | 'element' | 'video';
type AnyLayer = RecordingTextLayer | RecordingElementLayer | RecordingVideoOverlayLayer;
const LAYER_LABEL: Record<LayerKind, string> = { text: '文字', element: '元素#layer', video: '视频' };
interface LayerSelection { kind: LayerKind; id: string }
interface LayerGesture {
  kind: LayerKind;
  id: string;
  mode: 'move' | 'rotate' | `resize-${RecordingElementCorner}`;
  start: RecordingCanvasPoint;
  layer: AnyLayer;
  textSize?: { width: number; height: number };
  canceled: boolean;
}

export function RecordingLivePreview({ guides, timeline, project, videoFrame, videoRef, time, selectedLayer, disabled, onSelect, onSelectSource, onChange, onGestureStart, onGestureEnd }: {
  timeline: RecordingTimeline; project: RecordingProject; videoRef: RefObject<HTMLVideoElement | null>; time: number;
  guides?: boolean; videoFrame: ReactNode;
  selectedLayer?: LayerSelection; disabled: boolean;
  onSelect: (kind: LayerKind, id: string) => void;
  onSelectSource: () => void;
  onChange: (kind: LayerKind, id: string, patch: Partial<AnyLayer>) => void;
  onGestureStart: () => void;
  onGestureEnd: (canceled: boolean) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null), images = useRef(new Map<string, HTMLImageElement>());
  const overlayVideos = useRef(new Map<string, HTMLVideoElement>());
  const spriteCache = useRef(new Map<string, { signature: string; canvas: HTMLCanvasElement; width: number; height: number }>());
  const effectCanvas = useRef<HTMLCanvasElement | undefined>(undefined);
  const pictureCanvas = useRef<HTMLCanvasElement | undefined>(undefined);
  const pictureScratch = useRef<HTMLCanvasElement | undefined>(undefined);
  const contentCanvas = useRef<HTMLCanvasElement | undefined>(undefined);
  const zoomCanvas = useRef<HTMLCanvasElement | undefined>(undefined);
  const maskImage = useRef<{ key: string; canvas: HTMLCanvasElement } | undefined>(undefined);
  const [lines, setLines] = useState({ x: false, y: false });
  const gesture = useRef<LayerGesture | undefined>(undefined);
  const [imageVersion, setImageVersion] = useState(0);
  const video = useMemo(() => {
    try {
      const size = recordingPostSize(project.video, timeline.crop, timeline.geometry);
      return { width: Math.max(2, size.width), height: Math.max(2, size.height) };
    } catch {
      return { width: Math.max(2, project.video.width), height: Math.max(2, project.video.height) };
    }
  }, [project.video.width, project.video.height, timeline.crop, timeline.geometry]);
  const compositionLayout = useMemo(() => {
    if (!timeline.composition?.enabled) return undefined;
    try { return recordingCompositionLayout(timeline.composition, video); } catch { return undefined; }
  }, [timeline.composition, video.width, video.height]);
  // Zoom is authored on the source clock and cropped in source pixels, exactly as the export chain does.
  const zoomTrack = useMemo(() => buildRecordingPreviewZoom(timeline, project.events), [timeline.source, timeline.composition, project.events]);
  function sourceClock(milliseconds: number, playing: boolean) {
    if (playing) return milliseconds;
    try { return timelineSourceTime(timeline, milliseconds); } catch { return milliseconds; }
  }
  const stageZoom = recordingPreviewZoom(zoomTrack, project.video, sourceClock(time, false));
  // The player reports source time, but speech captions are timed on the edited output.
  function captionClock(source:number) {
    try { return recordingOutputTime({...timeline,repeat:1},source); } catch { return source; }
  }
  const captionTime = captionClock(time);
  const texts = timeline.texts ?? [], elements = timeline.elements ?? [];
  // Hidden video tracks cannot be drawn or selected. Locked tracks remain visible but cannot be edited.
  const videoOverlays = timeline.videoTrack?.hidden ? [] : timeline.videoOverlays ?? [];
  const videoTrackLocked = timeline.videoTrack?.locked === true;
  const selectedText = selectedLayer?.kind === 'text' ? texts.find(layer => layer.id === selectedLayer.id) : undefined;
  const selectedElement = selectedLayer?.kind === 'element' ? elements.find(layer => layer.id === selectedLayer.id) : undefined;
  const selectedVideo = selectedLayer?.kind === 'video' && !videoTrackLocked ? videoOverlays.find(layer => layer.id === selectedLayer.id) : undefined;

  useEffect(() => {
    let changed = false;
    for (const layer of elements) {
      if (layer.kind !== 'image' || !layer.image || images.current.has(layer.image.dataUrl)) continue;
      const image = new Image();
      image.onload = () => { images.current.set(layer.image!.dataUrl, image);setImageVersion(value => value + 1); };
      image.src = layer.image.dataUrl;
      changed = true;
    }
    const bgSource = timeline.composition?.frame.image?.source;
    if (bgSource && !images.current.has(bgSource)) {
      const image = new Image();
      image.onload = () => { images.current.set(bgSource, image);setImageVersion(value => value + 1); };
      image.src = bgSource;
      changed = true;
    }
    if (changed) setImageVersion(value => value + 1);
  }, [elements, timeline.composition?.frame.image?.source]);
  useEffect(() => {
    for (const layer of timeline.videoOverlays ?? []) {
      const key = layer.asset.fileName;
      if (overlayVideos.current.has(key)) continue;
      const element = document.createElement('video');
      element.crossOrigin = 'anonymous';element.muted = true;element.loop = true;element.preload = 'auto';
      element.src = `easyshot-media://recording/${project.id}/${key}`;
      element.addEventListener('loadeddata', () => setImageVersion(value => value + 1), { once: true });
      overlayVideos.current.set(key, element);
    }
  }, [timeline.videoOverlays, project.id]);

  function textMeasure(layer: RecordingTextLayer) {
    const key = `text:${layer.id}`, signature = JSON.stringify({ text: layer.text, size: layer.size, opacity: layer.opacity, weight: layer.weight,
      italic: layer.italic, align: layer.align, color: layer.color, background: layer.background, backgroundOpacity: layer.backgroundOpacity, outline: layer.outline, font: layer.font, video });
    const cached = spriteCache.current.get(key);
    if (cached?.signature === signature) return { canvas: cached.canvas, width: cached.width, height: cached.height };
    const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
    if (!context) throw new Error(t('无法创建实时文字画布'));
    const size = drawRecordingTextSprite(context, recordingTextSpriteSpec(layer), video);
    spriteCache.current.set(key, { signature, canvas, ...size });
    return { canvas, ...size };
  }
  function elementMeasure(layer: RecordingElementLayer) {
    const key = `element:${layer.id}`, signature = JSON.stringify({ ...layer, animation: undefined, video });
    const cached = spriteCache.current.get(key);
    if (cached?.signature === signature) return { canvas: cached.canvas, width: cached.width, height: cached.height };
    const image = layer.image ? images.current.get(layer.image.dataUrl) : undefined;
    if (layer.kind === 'image' && !image) return undefined;
    const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
    if (!context) throw new Error(t('无法创建实时元素画布'));
    const size = drawRecordingElementSprite(context, layer, video, recordingElementBox, image);
    spriteCache.current.set(key, { signature, canvas, ...size });
    return { canvas, ...size };
  }

  function videoBox(layer: RecordingVideoOverlayLayer) {
    return recordingVideoOverlayBox(layer, { videoWidth: layer.asset.width, videoHeight: layer.asset.height }, video);
  }

  function effectSize(width: number, height: number, effect: ReturnType<typeof recordingLayerVisualState>['effect']) {
    return effect ? { width: Math.ceil(width * 1.3), height: Math.ceil(height * 1.3) } : { width, height };
  }
  function drawEffect(context: CanvasRenderingContext2D, source: CanvasImageSource, width: number, height: number,
    effect: ReturnType<typeof recordingLayerVisualState>['effect'], progress: number, x: number, y: number) {
    if (!effect) { context.drawImage(source, x, y, width, height);return; }
    const tileWidth = Math.ceil(width * 1.3), tileHeight = Math.ceil(height * 1.3);
    const canvas = effectCanvas.current ?? document.createElement('canvas');effectCanvas.current = canvas;
    canvas.width = tileWidth;canvas.height = tileHeight;
    const effectContext = canvas.getContext('2d');
    if (!effectContext) { context.drawImage(source, x, y, width, height);return; }
    drawRecordingAnimationFrame(effectContext, source, width, height, tileWidth, tileHeight, effect, progress);
    context.drawImage(canvas, x, y, tileWidth, tileHeight);
  }

  function surface(ref: { current: HTMLCanvasElement | undefined }, width: number, height: number) {
    const canvas = ref.current ?? document.createElement('canvas'); ref.current = canvas;
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    return canvas;
  }
  function pictureMaskSurface(width: number, height: number, mask: RecordingMask) {
    const key = `${width}x${height}:${JSON.stringify(mask)}`, cached = maskImage.current;
    if (cached?.key === key) return cached.canvas;
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error(t('无法创建实时蒙版画布'));
    const image = context.createImageData(width, height); image.data.set(recordingPictureMaskRgba(width, height, mask)); context.putImageData(image, 0, 0);
    maskImage.current = { key, canvas };
    return canvas;
  }
  /** The export crops the raw source and scales it back before anything is composited, so the stage does the same. */
  function zoomSurface(element: HTMLVideoElement, view: RecordingPreviewZoom) {
    const canvas = surface(zoomCanvas, project.video.width, project.video.height), context = canvas.getContext('2d');
    if (!context) return element;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(element, view.x, view.y, view.width, view.height, 0, 0, canvas.width, canvas.height);
    return canvas;
  }
  /** Keying and masking change alpha per pixel, so they run on an off-screen copy before the frame is placed. */
  function drawPicture(width: number, height: number, element: HTMLVideoElement, view?: RecordingPreviewZoom) {
    const canvas = surface(pictureCanvas, width, height), context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return undefined;
    context.clearRect(0, 0, width, height);
    if (element.readyState >= 2) {
      const source = view ? zoomSurface(element, view) : element;
      const crop = timeline.crop ?? { x: 0, y: 0, width: project.video.width, height: project.video.height };
      const geometry = timeline.geometry ?? { rotation: 0, flipHorizontal: false, flipVertical: false };
      const quarterTurn = geometry.rotation === 90 || geometry.rotation === 270;
      const drawWidth = quarterTurn ? height : width, drawHeight = quarterTurn ? width : height;
      context.save();
      context.translate(width / 2, height / 2);
      context.rotate(geometry.rotation * Math.PI / 180);
      context.scale(geometry.flipHorizontal ? -1 : 1, geometry.flipVertical ? -1 : 1);
      context.drawImage(source, crop.x, crop.y, crop.width, crop.height, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
      context.restore();
    }
    else { context.fillStyle = '#000';context.fillRect(0, 0, width, height); }
    const picture = activeRecordingPicture(timeline.picture), beauty = recordingBeautySettings(picture?.beauty);
    if (beauty && beauty.opacity > 0) {
      const scratch = surface(pictureScratch, width, height), scratchContext = scratch.getContext('2d');
      if (scratchContext) {
        scratchContext.clearRect(0, 0, width, height);
        scratchContext.filter = `blur(${beauty.sigma}px)`;
        scratchContext.drawImage(canvas, 0, 0);
        scratchContext.filter = 'none';
        context.save(); context.globalAlpha = beauty.opacity; context.drawImage(scratch, 0, 0); context.restore();
      }
    }
    if (beauty && beauty.gain > 1) {
      const scratch = surface(pictureScratch, width, height), scratchContext = scratch.getContext('2d');
      if (scratchContext) {
        scratchContext.clearRect(0, 0, width, height);
        scratchContext.filter = `brightness(${beauty.gain})`;
        scratchContext.drawImage(canvas, 0, 0);
        scratchContext.filter = 'none';
        context.clearRect(0, 0, width, height); context.drawImage(scratch, 0, 0);
      }
    }
    const keying = recordingKeyingSettings(picture?.keying);
    if (keying) {
      try {
        const image = context.getImageData(0, 0, width, height), data = image.data, [keyR, keyG, keyB] = keying.color;
        for (let i = 0; i < data.length; i += 4) {
          const dr = data[i] - keyR, dg = data[i + 1] - keyG, db = data[i + 2] - keyB;
          const diff = Math.sqrt((dr * dr + dg * dg + db * db) / (255 * 255 * 3));
          const factor = keying.blend > 0 ? Math.max(0, Math.min(1, (diff - keying.similarity) / keying.blend)) : (diff > keying.similarity ? 1 : 0);
          data[i + 3] = Math.round(data[i + 3] * factor);
        }
        context.putImageData(image, 0, 0);
      } catch { /* a tainted frame cannot be keyed; the exported file remains authoritative */ }
    }
    if (picture?.mask) {
      try {
        context.save(); context.globalCompositeOperation = 'destination-in';
        context.drawImage(pictureMaskSurface(width, height, picture.mask), 0, 0);
        context.restore();
      } catch { /* invalid drafts leave the frame unmasked */ }
    }
    return canvas;
  }

  function draw(milliseconds: number) {
    const canvas = canvasRef.current, element = videoRef.current;
    if (!canvas || !element) return;
    const targetSurface = compositionLayout ? surface(contentCanvas, video.width, video.height) : canvas;
    if (!compositionLayout && (canvas.width !== video.width || canvas.height !== video.height)) {
      canvas.width = video.width;canvas.height = video.height;
    }
    const context = targetSurface.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, video.width, video.height);
    const view = recordingPreviewZoom(zoomTrack, project.video, sourceClock(milliseconds, !element.paused));
    const picture = drawPicture(video.width, video.height, element, view);
    if (picture) {
      const transform = activeRecordingPicture(timeline.picture)?.transform;
      if (transform) {
        const placement = recordingTransformPlacement(transform, video);
        context.save();
        context.translate(video.width / 2 + placement.offsetX, video.height / 2 + placement.offsetY);
        context.rotate(placement.rotation * Math.PI / 180);
        context.scale(placement.scale, placement.scale);
        context.drawImage(picture, -video.width / 2, -video.height / 2);
        context.restore();
      } else context.drawImage(picture, 0, 0);
    }
    const sourceOpacity = recordingClipOpacityAt(timeline.segments, element.currentTime * 1000);
    if (sourceOpacity < 1) { context.save();context.globalAlpha = 1 - sourceOpacity;context.fillStyle = '#000';context.fillRect(0, 0, video.width, video.height);context.restore(); }

    const at = captionClock(milliseconds);
    for (const layer of texts) {
      if (at < layer.start || at >= layer.end) continue;
      const base = textMeasure(layer), state = recordingLayerVisualState(layer, at, base);
      if (!state.active || state.opacity <= 0) continue;
      const size = effectSize(base.width, base.height, state.effect);
      const centerX = layer.x * video.width + state.offsetX, centerY = layer.y * video.height + state.offsetY;
      const x = layer.align === 'left' ? centerX : layer.align === 'right' ? centerX - size.width : centerX - size.width / 2;
      context.save();context.globalAlpha = state.opacity;
      drawEffect(context, base.canvas, base.width, base.height, state.effect, state.effectProgress, x, centerY - size.height / 2);
      context.restore();
    }
    for (const layer of elements) {
      const box = recordingElementBox(layer, video), state = recordingLayerVisualState(layer, milliseconds, box);
      if (!state.active || state.opacity <= 0) continue;
      const sprite = elementMeasure(layer);
      if (!sprite) continue;
      const size = effectSize(sprite.width, sprite.height, state.effect);
      const centerX = layer.x * video.width + state.offsetX, centerY = layer.y * video.height + state.offsetY;
      context.save();context.globalAlpha = state.opacity;
      drawEffect(context, sprite.canvas, sprite.width, sprite.height, state.effect, state.effectProgress, centerX - size.width / 2, centerY - size.height / 2);
      context.restore();
    }
    for (const layer of videoOverlays) {
      if (milliseconds < layer.start || milliseconds > layer.end) continue;
      const element = overlayVideos.current.get(layer.asset.fileName);
      if (!element || element.readyState < 2) continue;
      const local = ((milliseconds - layer.start) / 1000) % Math.max(.1, layer.asset.durationMs / 1000);
      if (Math.abs(element.currentTime - local) > .12) element.currentTime = local;
      const box = videoBox(layer);
      context.save();context.globalAlpha = layer.opacity / 100;
      context.drawImage(element, box.x, box.y, box.width, box.height);
      context.restore();
    }
    if (compositionLayout && timeline.composition) {
      const outW = compositionLayout.width, outH = compositionLayout.height;
      if (canvas.width !== outW || canvas.height !== outH) { canvas.width = outW;canvas.height = outH; }
      const stageCtx = canvas.getContext('2d');
      if (!stageCtx) return;
      stageCtx.clearRect(0, 0, outW, outH);
      const frame = timeline.composition.frame;
      if (frame.background === 'blurred') {
        drawBlurredBackground(stageCtx, frame, targetSurface, video.width, video.height);
      } else if (frame.background === 'transparent') {
        stageCtx.fillStyle = '#000';stageCtx.fillRect(0, 0, outW, outH);
      } else {
        const bgImg = frame.image ? images.current.get(frame.image.source) : undefined;
        drawFrameBackground(stageCtx, frame, bgImg);
      }
      const box = compositionLayout.content, r = compositionLayout.radius;
      if (frame.shadow !== 'none') {
        stageCtx.save();
        applyFrameShadow(stageCtx, frame);
        stageCtx.fillStyle = '#000';
        stageCtx.beginPath();
        stageCtx.roundRect(box.x, box.y, box.width, box.height, r);
        stageCtx.fill();
        stageCtx.restore();
      }
      stageCtx.save();
      stageCtx.beginPath();
      stageCtx.roundRect(box.x, box.y, box.width, box.height, r);
      stageCtx.clip();
      if (compositionLayout.cover) {
        const cw = compositionLayout.cover.width, ch = compositionLayout.cover.height;
        stageCtx.drawImage(targetSurface, box.x - (cw - box.width) / 2, box.y - (ch - box.height) / 2, cw, ch);
      } else {
        stageCtx.drawImage(targetSurface, box.x, box.y, box.width, box.height);
      }
      stageCtx.restore();
    }
  }

  useEffect(() => {
    let frame = 0, previous = 0;
    const tick = (now: number) => {
      if (now - previous >= 28) {
        const element = videoRef.current;
        draw(element && !element.paused ? element.currentTime * 1000 : time);
        previous = now;
      }
      frame = requestAnimationFrame(tick);
    };
    draw(time);frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [timeline, time, imageVersion, videoRef]);

  const selectedBox = useMemo(() => {
    if (selectedText && (captionTime < selectedText.start || captionTime >= selectedText.end)) return undefined;
    if (selectedText) {
      try {
        const base = textMeasure(selectedText), state = recordingLayerVisualState(selectedText, time, base);
        const scale = selectedText.animation?.enterEffect || selectedText.animation?.exitEffect ? Math.max(.7, state.effectProgress) : 1;
        const width = base.width * scale / video.width * 100, height = base.height * scale / video.height * 100;
        // The anchor is the left, right or centre edge depending on alignment, exactly as the sprite is drawn.
        const anchorX = selectedText.x * 100 + state.offsetX / video.width * 100;
        const centerX = selectedText.align === 'left' ? anchorX + width / 2 : selectedText.align === 'right' ? anchorX - width / 2 : anchorX;
        return { kind: 'text' as const, index: texts.findIndex(layer => layer.id === selectedText.id), centerX, centerY: selectedText.y * 100 + state.offsetY / video.height * 100, width, height, rotation: 0 };
      } catch { return undefined; }
    }
    if (selectedVideo) {
      const box = videoBox(selectedVideo);
      return {
        kind: 'video' as const, index: videoOverlays.findIndex(layer => layer.id === selectedVideo.id),
        centerX: selectedVideo.x * 100, centerY: selectedVideo.y * 100,
        width: box.width / video.width * 100, height: box.height / video.height * 100, rotation: 0,
      };
    }
    if (!selectedElement) return undefined;
    const state = recordingLayerVisualState(selectedElement, time, recordingElementBox(selectedElement, video));
    const scale = selectedElement.animation?.enterEffect || selectedElement.animation?.exitEffect ? Math.max(.7, state.effectProgress) : 1;
    return {
      kind: 'element' as const, index: elements.findIndex(layer => layer.id === selectedElement.id),
      centerX: selectedElement.x * 100 + state.offsetX / video.width * 100, centerY: selectedElement.y * 100 + state.offsetY / video.height * 100,
      width: selectedElement.width * 100 * scale, height: selectedElement.height * 100 * scale, rotation: selectedElement.rotation,
    };
  }, [selectedText, selectedElement, selectedVideo, time, captionTime, texts, elements, videoOverlays, video.width, video.height]);

  function point(event: ReactPointerEvent<HTMLElement>): RecordingCanvasPoint {
    const canvas = canvasRef.current!.getBoundingClientRect();
    return { x: (event.clientX - canvas.left) / Math.max(1, canvas.width), y: (event.clientY - canvas.top) / Math.max(1, canvas.height) };
  }

  function cleanupGesture() {
    window.removeEventListener('keydown', escape);
  }
  function finish(canceled: boolean) {
    const current = gesture.current;
    if (!current) return;
    setLines({ x: false, y: false });
    current.canceled = canceled;
    gesture.current = undefined;cleanupGesture();onGestureEnd(canceled);
  }
  function escape(event: KeyboardEvent) {
    if (event.key === 'Escape' && gesture.current) { event.preventDefault();finish(true); }
  }
  function begin(event: ReactPointerEvent<HTMLElement>, kind: LayerKind, layer: AnyLayer, mode: LayerGesture['mode']) {
    if (disabled) return;
    event.preventDefault();event.stopPropagation();event.currentTarget.setPointerCapture(event.pointerId);
    onSelect(kind, layer.id);onGestureStart();
    gesture.current = { kind, id: layer.id, mode, start: point(event), layer: structuredClone(layer), ...(kind === 'text' ? { textSize: textMeasure(layer as RecordingTextLayer) } : {}), canceled: false };
    window.addEventListener('keydown', escape);
  }
  function move(event: ReactPointerEvent<HTMLElement>) {
    const current = gesture.current;
    if (!current) return;
    const at = point(event);
    if (current.mode === 'move') {
      const next = moveRecordingCanvasLayer(current.layer, at.x - current.start.x, at.y - current.start.y);
      const snap = guides && !event.altKey;
      const x = !!snap && Math.abs(next.x - .5) < .016, y = !!snap && Math.abs(next.y - .5) < .016;
      setLines({ x, y });
      onChange(current.kind, current.id, { ...next, x: x ? .5 : next.x, y: y ? .5 : next.y });
    }
    else if (current.mode === 'rotate' && current.kind === 'element') onChange(current.kind, current.id, { rotation: rotateRecordingElementFromPointers(current.layer as RecordingElementLayer, current.start, at) });
    else if (current.kind === 'text') {
      const layer = current.layer as RecordingTextLayer, size = current.textSize ?? { width: 1, height: 1 };
      const horizontal = current.mode.endsWith('e') ? at.x - (layer.x - size.width / video.width / 2) : (layer.x + size.width / video.width / 2) - at.x;
      const vertical = current.mode.includes('s') ? at.y - (layer.y - size.height / video.height / 2) : (layer.y + size.height / video.height / 2) - at.y;
      const nextSize = Math.max(8, Math.min(512, Math.round(layer.size * Math.max(0.05, Math.max(Math.abs(horizontal) / (size.width / video.width), Math.abs(vertical) / (size.height / video.height))))));
      onChange('text', current.id, { size: nextSize });
    }
    else onChange(current.kind, current.id, resizeRecordingElementFromCorner(current.layer as RecordingElementLayer | RecordingVideoOverlayLayer, current.mode.slice(7) as RecordingElementCorner, at));
  }
  function pointerUp(event: ReactPointerEvent<HTMLElement>) {
    if (!gesture.current) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    finish(false);
  }
  function pointerCancel(event: ReactPointerEvent<HTMLElement>) {
    if (!gesture.current) return;
    event.currentTarget.releasePointerCapture(event.pointerId);
    finish(true);
  }
  function selectAt(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (disabled) return;
    const at = point(event);
    if (!videoTrackLocked) for (const layer of [...videoOverlays].reverse()) {
      if (time < layer.start || time > layer.end) continue;
      const box = videoBox(layer);
      if (at.x * video.width >= box.x && at.x * video.width <= box.x + box.width
        && at.y * video.height >= box.y && at.y * video.height <= box.y + box.height) { onSelect('video', layer.id);return; }
    }
    for (const layer of [...elements].reverse()) {
      const state = recordingLayerVisualState(layer, time, recordingElementBox(layer, video));
      if (state.active && Math.abs(at.x * video.width - (layer.x * video.width + state.offsetX)) <= layer.width * video.width / 2
        && Math.abs(at.y * video.height - (layer.y * video.height + state.offsetY)) <= layer.height * video.height / 2) { onSelect('element', layer.id);return; }
    }
    for (const layer of [...texts].reverse()) {
      try {
        if (captionTime < layer.start || captionTime >= layer.end) continue;
        const size = textMeasure(layer), state = recordingLayerVisualState(layer, captionTime, size);
        const centerX = layer.x * video.width + state.offsetX, centerY = layer.y * video.height + state.offsetY;
        const left = layer.align === 'left' ? centerX : layer.align === 'right' ? centerX - size.width : centerX - size.width / 2;
        if (state.active && at.x * video.width >= left && at.x * video.width <= left + size.width && Math.abs(at.y * video.height - centerY) <= size.height / 2) { onSelect('text', layer.id);return; }
      } catch { /* invalid drafts remain editable through the inspector */ }
    }
    onSelectSource();
  }

  const selectedCanvasLayer = selectedText ?? selectedElement ?? selectedVideo;
  const stageW = compositionLayout?.width ?? video.width, stageH = compositionLayout?.height ?? video.height;
  const frameRatio = stageW / stageH;

  return <div className="studio-live-stage">
    <div className="studio-live-frame" style={{ aspectRatio: `${stageW} / ${stageH}`, '--studio-frame-ratio': `${frameRatio}` } as CSSProperties}>
    {videoFrame}
    <canvas ref={canvasRef} className="studio-live-canvas" width={stageW} height={stageH} aria-label={t('实时合成预览')} onPointerDown={selectAt} />
    {lines.x && <i className="studio-guide vertical" />}
    {lines.y && <i className="studio-guide horizontal" />}
    {stageZoom && <div className="studio-live-zoom" aria-label={t('实时缩放倍率')}>{stageZoom.scale.toFixed(1)}×</div>}
    {selectedBox && selectedCanvasLayer && <div className={`studio-canvas-selection ${selectedBox.kind}${selectedBox.rotation ? ' rotated' : ''}`} role="group"
      aria-label={t('{kind}画布选择框', { kind: t(LAYER_LABEL[selectedBox.kind]) })}
      style={{ left: `${selectedBox.centerX - selectedBox.width / 2}%`, top: `${selectedBox.centerY - selectedBox.height / 2}%`, width: `${selectedBox.width}%`, height: `${selectedBox.height}%`, transform: `rotate(${selectedBox.rotation}deg)` }}
      onPointerDown={event => begin(event, selectedBox.kind, selectedCanvasLayer, 'move')}
      onPointerMove={move} onPointerUp={pointerUp} onPointerCancel={pointerCancel}>
      {(['nw', 'ne', 'sw', 'se'] as RecordingElementCorner[]).map(corner => <button key={corner} type="button" className={`studio-canvas-handle ${corner}`}
        aria-label={t('{kind} {index} {corner}调整大小', { kind: t(LAYER_LABEL[selectedBox.kind]), index: selectedBox.index + 1, corner: t(corner === 'nw' ? '左上角' : corner === 'ne' ? '右上角' : corner === 'sw' ? '左下角' : '右下角') })} disabled={disabled}
        onPointerDown={event => begin(event, selectedBox.kind, selectedCanvasLayer, `resize-${corner}`)}
        onPointerMove={move} onPointerUp={pointerUp} onPointerCancel={pointerCancel} />)}
      {selectedBox.kind === 'element' && <button type="button" className="studio-canvas-rotate" aria-label={t('旋转元素 {index}', { index: selectedBox.index + 1 })} disabled={disabled}
        onPointerDown={event => begin(event, 'element', selectedElement!, 'rotate')} onPointerMove={move} onPointerUp={pointerUp} onPointerCancel={pointerCancel} />}
    </div>}
    </div>
  </div>;
}
