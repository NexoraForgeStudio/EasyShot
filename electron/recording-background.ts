import { BrowserWindow } from 'electron';
import type { RecordingComposition, RecordingElementLayer, RecordingProjectEvent, RecordingShortcutAppearance, RecordingTextLayer } from '../src/shared/model.js';
import { recordingCompositionLayout } from '../src/shared/recording-composition.ts';
import { applyFrameShadow, drawFrameBackground } from '../src/shared/frame-background.ts';
import { drawRecordingShortcut, parseRecordingShortcutAppearance, recordingShortcutBox, recordingShortcutLabels } from '../src/shared/recording-shortcut.ts';
import type { RecordingShortcutAtlas } from '../src/shared/recording-shortcut.ts';
import { MAX_RECORDING_TEXT_LINES, RECORDING_TEXT_WRAP_RATIO, drawRecordingTextSprite, recordingTextLines, recordingTextSpriteSpec } from '../src/shared/recording-text.ts';
import type { RecordingTextSprite } from '../src/shared/recording-text.ts';
import { drawRecordingElementSprite, recordingElementBox } from '../src/shared/recording-elements.ts';
import { drawRecordingAnimationFrame, RECORDING_ANIMATION_FRAME_COUNT, recordingAnimationAtlasInfo } from '../src/shared/recording-animation.ts';

async function withRecordingCanvas<T>(signal: AbortSignal, render: (window: BrowserWindow) => Promise<T>): Promise<T> {
  if (signal.aborted) throw new Error('时间线渲染已取消');
  const window = new BrowserWindow({ show: false, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const task = (async () => {
    await window.loadURL('data:text/html,<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:">');
    return render(window);
  })();
  let abort: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      abort = () => reject(new Error('时间线渲染已取消'));
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => reject(new Error('视频画布生成超时')), 15000);
      if (signal.aborted) abort();
    })]);
  } finally {
    clearTimeout(timer);if (abort) signal.removeEventListener('abort', abort);
    if (!window.isDestroyed()) window.destroy();
  }
}
export async function renderRecordingDecoration(composition: RecordingComposition, video: { width: number; height: number }, signal: AbortSignal): Promise<{ background: Uint8Array; mask: Uint8Array }> {
  const layout = recordingCompositionLayout(composition, video);
  return withRecordingCanvas(signal, async window => {
    const result: unknown = await window.webContents.executeJavaScript(`(async () => {
      const { composition, layout } = ${JSON.stringify({ composition, layout })};
      const drawBackground = ${drawFrameBackground.toString()}, shadow = ${applyFrameShadow.toString()};
      const canvas = document.createElement('canvas');canvas.width = layout.width;canvas.height = layout.height;
      const context = canvas.getContext('2d');if (!context) throw new Error('无法创建视频背景画布');
      // A blurred frame takes its backing from the video itself in the FFmpeg graph, so this PNG keeps
      // only the drop shadow and stays transparent everywhere else.
      const blurred = composition.frame.background === 'blurred';
      if (!blurred) {
        context.fillStyle = '#000000';context.fillRect(0, 0, canvas.width, canvas.height);
        let image;
        if (composition.frame.background === 'image') {
          image = new Image();image.src = composition.frame.image.source;await image.decode();
          if (image.naturalWidth !== composition.frame.image.width || image.naturalHeight !== composition.frame.image.height) throw new Error('视频背景图片尺寸不符');
        }
        drawBackground(context, composition.frame, image);
      }
      const box = layout.content;
      if (composition.frame.shadow !== 'none') {
        context.save();shadow(context, composition.frame);context.fillStyle = '#000000';
        context.beginPath();context.roundRect(box.x, box.y, box.width, box.height, layout.radius);context.fill();context.restore();
      }
      const mask = document.createElement('canvas');mask.width = box.width;mask.height = box.height;
      const alpha = mask.getContext('2d');if (!alpha) throw new Error('无法创建视频圆角蒙版');
      alpha.fillStyle = '#000000';alpha.fillRect(0, 0, mask.width, mask.height);
      alpha.fillStyle = '#ffffff';alpha.beginPath();alpha.roundRect(0, 0, mask.width, mask.height, layout.radius);alpha.fill();
      return [canvas.toDataURL('image/png'), mask.toDataURL('image/png')];
    })()`);
    if (!Array.isArray(result) || result.length !== 2) throw new Error('视频背景或圆角蒙版生成失败');
    const background: unknown = result[0], mask: unknown = result[1];
    if (typeof background !== 'string' || typeof mask !== 'string' || ![background, mask].every(value => value.startsWith('data:image/png;base64,') && value.length < 128 * 1024 * 1024)) throw new Error('视频背景或圆角蒙版生成失败');
    return { background: Buffer.from(background.slice(22), 'base64'), mask: Buffer.from(mask.slice(22), 'base64') };
  });
}
export async function renderRecordingShortcuts(appearance: RecordingShortcutAppearance, video: { width: number; height: number }, events: readonly RecordingProjectEvent[], signal: AbortSignal): Promise<RecordingShortcutAtlas> {
  const parsed = parseRecordingShortcutAppearance(appearance), labels = recordingShortcutLabels(events);
  return withRecordingCanvas(signal, async window => {
    const result: unknown = await window.webContents.executeJavaScript(`(() => {
      const { appearance, video, labels } = ${JSON.stringify({ appearance: parsed, video, labels })};
      const draw = ${drawRecordingShortcut.toString()}, box = ${recordingShortcutBox.toString()};
      const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
      if (!context) throw new Error('无法创建快捷键画布');
      context.font = '600 ' + appearance.size + 'px system-ui';
      const boxes = labels.map(label => box(video, appearance, context.measureText(label).width));
      const width = Math.max(1, ...boxes.map(box => box.width)), height = appearance.size + 20;
      if (width > 8192 || height * (labels.length + 1) > 8192 || width * height * (labels.length + 1) > 16000000) throw new Error('快捷键图集超过画布上限');
      canvas.width = width; canvas.height = height * (labels.length + 1);
      labels.forEach((label, i) => draw(context, appearance, label, { ...boxes[i], x: 0, y: (i + 1) * height }));
      return { png: canvas.toDataURL('image/png'), width, height, boxes };
    })()`);
    if (!result || typeof result !== 'object' || !('png' in result) || !('width' in result) || !('height' in result) || !('boxes' in result)
      || typeof result.png !== 'string' || !result.png.startsWith('data:image/png;base64,') || result.png.length >= 128 * 1024 * 1024
      || typeof result.width !== 'number' || typeof result.height !== 'number' || !Array.isArray(result.boxes) || result.boxes.length !== labels.length) throw new Error('快捷键图集生成失败');
    const boxes = result.boxes.map(box => {
      if (!box || typeof box !== 'object' || !['x', 'y', 'width', 'height'].every(key => typeof box[key] === 'number' && Number.isInteger(box[key]))) throw new Error('快捷键图集位置无效');
      return { x: Number(box.x), y: Number(box.y), width: Number(box.width), height: Number(box.height) };
    });
    return { png: Buffer.from(result.png.slice(22), 'base64'), width: result.width, height: result.height, boxes, labels };
  });
}
/** One tight PNG per caption, sized by the same typography the studio preview will show. */
export async function renderRecordingTextLayers(layers: readonly RecordingTextLayer[], video: { width: number; height: number }, signal: AbortSignal): Promise<RecordingTextSprite[]> {
  const specs = layers.map(recordingTextSpriteSpec), animations = layers.map(layer => layer.animation);
  return withRecordingCanvas(signal, async window => {
    const result: unknown = await window.webContents.executeJavaScript(`(async () => {
      const { specs, animations, video } = ${JSON.stringify({ specs, animations, video })};
      const wrap = ${recordingTextLines.toString()}, draw = ${drawRecordingTextSprite.toString()}, maxLines = ${MAX_RECORDING_TEXT_LINES}, RECORDING_TEXT_WRAP_RATIO = ${RECORDING_TEXT_WRAP_RATIO};
      const atlasInfo = ${recordingAnimationAtlasInfo.toString()}, drawFrame = ${drawRecordingAnimationFrame.toString()}, RECORDING_ANIMATION_FRAME_COUNT = ${RECORDING_ANIMATION_FRAME_COUNT};
      const bases = specs.map(spec => {
        const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
        if (!context) throw new Error('无法创建文字画布');
        const box = draw(context, spec, video, wrap, maxLines);
        return [canvas.toDataURL('image/png'), box.width, box.height];
      });
      return Promise.all(bases.map(async ([data, width, height], index) => {
        const info = atlasInfo(animations[index]);
        if (info.frames === 1) return [data, width, height, 1, 0];
        const image = new Image();image.src = data;await image.decode();
        const tileWidth = Math.ceil(width * 1.3), tileHeight = Math.ceil(height * 1.3);
        const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
        if (!context) throw new Error('无法创建文字动画图集');
        canvas.width = tileWidth;canvas.height = tileHeight * info.frames;
        for (let frame = 0; frame < info.frames; frame++) {
          let effect, progress;
          if (frame < info.entranceFrames) { effect = animations[index].enterEffect;progress = (frame + 1) / info.entranceFrames; }
          else if (frame === info.holdFrame) { progress = 1; }
          else { effect = animations[index].exitEffect;progress = 1 - (frame - info.holdFrame) / Math.max(1, info.exitFrames); }
          context.save();context.translate(0, frame * tileHeight);drawFrame(context, image, width, height, tileWidth, tileHeight, effect, progress);context.restore();
        }
        return [canvas.toDataURL('image/png'), tileWidth, tileHeight, info.frames, info.holdFrame];
      }));
    })()`);
    if (!Array.isArray(result) || result.length !== specs.length) throw new Error('文字图层精灵图生成失败');
    return result.map(entry => {
      if (!Array.isArray(entry) || entry.length !== 5 || typeof entry[0] !== 'string' || !entry[0].startsWith('data:image/png;base64,')
        || entry[0].length >= 128 * 1024 * 1024 || typeof entry[1] !== 'number' || typeof entry[2] !== 'number'
        || !Number.isInteger(entry[1]) || !Number.isInteger(entry[2]) || entry[1] < 2 || entry[2] < 2 || entry[1] > 8192 || entry[2] > 8192
        || !Number.isInteger(entry[3]) || !Number.isInteger(entry[4]) || entry[3] < 1 || entry[4] < 0 || entry[4] >= entry[3]) throw new Error('文字图层精灵图生成失败');
      return { png: Buffer.from(entry[0].slice(22), 'base64'), width: entry[1], height: entry[2], frames: entry[3], holdFrame: entry[4] };
    });
  });
}
/** One rotated PNG per vector or system-emoji element, with the same output-picture basis as captions. */
export async function renderRecordingElementLayers(layers: readonly RecordingElementLayer[], video: { width: number; height: number }, signal: AbortSignal): Promise<RecordingTextSprite[]> {
  return withRecordingCanvas(signal, async window => {
    const result: unknown = await window.webContents.executeJavaScript(`(async () => {
      const { layers, video } = ${JSON.stringify({ layers, video })};
      const box = ${recordingElementBox.toString()}, draw = ${drawRecordingElementSprite.toString()};
      const atlasInfo = ${recordingAnimationAtlasInfo.toString()}, drawFrame = ${drawRecordingAnimationFrame.toString()}, RECORDING_ANIMATION_FRAME_COUNT = ${RECORDING_ANIMATION_FRAME_COUNT};
      const bases = await Promise.all(layers.map(async layer => {
        const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
        if (!context) throw new Error('无法创建元素画布');
        let image;
        if (layer.kind === 'image') {
          image = new Image();image.src = layer.image.dataUrl;await image.decode();
          if (image.naturalWidth !== layer.image.width || image.naturalHeight !== layer.image.height) throw new Error('图片元素尺寸与项目元数据不一致');
        }
        const size = draw(context, layer, video, box, image);
        return [canvas.toDataURL('image/png'), size.width, size.height];
      }));
      return Promise.all(bases.map(async ([data, width, height], index) => {
        const info = atlasInfo(layers[index].animation);
        if (info.frames === 1) return [data, width, height, 1, 0];
        const image = new Image();image.src = data;await image.decode();
        const tileWidth = Math.ceil(width * 1.3), tileHeight = Math.ceil(height * 1.3);
        const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
        if (!context) throw new Error('无法创建元素动画图集');
        canvas.width = tileWidth;canvas.height = tileHeight * info.frames;
        for (let frame = 0; frame < info.frames; frame++) {
          let effect, progress;
          if (frame < info.entranceFrames) { effect = layers[index].animation.enterEffect;progress = (frame + 1) / info.entranceFrames; }
          else if (frame === info.holdFrame) { progress = 1; }
          else { effect = layers[index].animation.exitEffect;progress = 1 - (frame - info.holdFrame) / Math.max(1, info.exitFrames); }
          context.save();context.translate(0, frame * tileHeight);drawFrame(context, image, width, height, tileWidth, tileHeight, effect, progress);context.restore();
        }
        return [canvas.toDataURL('image/png'), tileWidth, tileHeight, info.frames, info.holdFrame];
      }));
    })()`);
    if (!Array.isArray(result) || result.length !== layers.length) throw new Error('元素图层精灵图生成失败');
    return result.map(entry => {
      if (!Array.isArray(entry) || entry.length !== 5 || typeof entry[0] !== 'string' || !entry[0].startsWith('data:image/png;base64,')
        || entry[0].length >= 128 * 1024 * 1024 || typeof entry[1] !== 'number' || typeof entry[2] !== 'number'
        || !Number.isInteger(entry[1]) || !Number.isInteger(entry[2]) || entry[1] < 2 || entry[2] < 2 || entry[1] > 8192 || entry[2] > 8192
        || !Number.isInteger(entry[3]) || !Number.isInteger(entry[4]) || entry[3] < 1 || entry[4] < 0 || entry[4] >= entry[3]) throw new Error('元素图层精灵图生成失败');
      return { png: Buffer.from(entry[0].slice(22), 'base64'), width: entry[1], height: entry[2], frames: entry[3], holdFrame: entry[4] };
    });
  });
}
