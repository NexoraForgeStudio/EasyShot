import type { RecordingAnnotationInput, RecordingEffects, RecordingInput, RecordingProjectEvent, RecordingVideo, RecordingRegion, Point } from './shared/model';
import { zoomViewport } from './shared/recording-effects';
import { recordingGeometry, parseRecordingVideo } from './shared/recording-video';
import { recordingCursorPixels } from './shared/recording-cursor';
import { parseRecordingClickAppearance, recordingClickPixels } from './shared/recording-click';
import { drawRecordingShortcut, parseRecordingShortcutAppearance, recordingShortcutBox } from './shared/recording-shortcut';
import { parseRecordingCameraShape, recordingCameraLayout } from './shared/recording-camera';
import { t } from './shared/messages';
import { drawRecordingAnnotations, RecordingAnnotationState } from './shared/recording-annotation';

export async function composeRecording(desktop: MediaStream, camera: MediaStream | undefined, effects: RecordingEffects, failed: (error: Error) => void, options: RecordingVideo = { fps: 30 }, region?: RecordingRegion, retainRaw = false, independentCursor = false) {
  const video = document.createElement('video'); video.muted = true; video.playsInline = true; video.srcObject = desktop;
  const face = document.createElement('video'); face.muted = true; face.playsInline = true;
  let timer: ReturnType<typeof setInterval> | undefined;
  let output: MediaStream | undefined;
  let rawStream: MediaStream | undefined;
  try {
    await video.play();
    if (camera) { face.srcObject = camera; await face.play(); }
    if (!video.videoWidth || !video.videoHeight || (camera && (!face.videoWidth || !face.videoHeight))) throw new Error(t('视频来源没有可用画面'));
    const sourceSize = { width: video.videoWidth, height: video.videoHeight };
    const { crop, width, height } = recordingGeometry(sourceSize, options, region);
    const { fps } = parseRecordingVideo(options);
    const clickAppearance = effects.clickAppearance === undefined ? undefined : parseRecordingClickAppearance(effects.clickAppearance);
    const shortcutAppearance = effects.shortcutAppearance === undefined ? undefined : parseRecordingShortcutAppearance(effects.shortcutAppearance);
    const cameraShape = effects.cameraShape === undefined ? undefined : parseRecordingCameraShape(effects.cameraShape);
    const clickSprites = new Map<number, HTMLCanvasElement>();
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const windowsCapture = navigator.platform.includes('Win');
    const captureContext: CanvasRenderingContext2DSettings = { willReadFrequently: windowsCapture };
    const c = canvas.getContext('2d', captureContext);
    if (!c) throw new Error(t('无法创建录屏合成画布'));
    const raw = retainRaw ? document.createElement('canvas') : undefined;
    if (raw) { raw.width = width; raw.height = height; }
    const rawContext = raw?.getContext('2d', captureContext);
    if (raw && !rawContext) throw new Error(t('无法创建录屏原始素材画布'));
    const arrow = independentCursor ? document.createElement('canvas') : undefined;
    if (arrow) {
      arrow.width = arrow.height = 24;
      const context = arrow.getContext('2d');
      if (!context) throw new Error(t('无法创建独立光标画布'));
      const pixels = context.createImageData(24, 24); pixels.data.set(recordingCursorPixels(24, '#ffffff')); context.putImageData(pixels, 0, 0);
    }
    let pointer: Point = { x: 0.5, y: 0.5 }, inside = false, zoomed = false, label = '', labelUntil = 0;
    let zoom = 1;
    const clicks: { point: Point; at: number }[] = [];
    const annotations = new RecordingAnnotationState();
    const push = (event: RecordingInput, at = 0): RecordingProjectEvent | undefined => {
      if (event.type === 'pointer' || event.type === 'click') {
        const wasInside = inside;
        pointer = { x:((event.x-event.bounds.x)/event.bounds.width*sourceSize.width-crop.x)/crop.width, y:((event.y-event.bounds.y)/event.bounds.height*sourceSize.height-crop.y)/crop.height };
        inside = pointer.x >= 0 && pointer.x <= 1 && pointer.y >= 0 && pointer.y <= 1;
        if (clickAppearance && wasInside && !inside) clicks.length = 0;
        if (event.type === 'click' && effects.clicks && inside) {
          if (clickAppearance) clicks.length = 0;
          clicks.push({ point:{ ...pointer }, at:performance.now() });
        }
        if (wasInside && !inside && (independentCursor || effects.zoom || effects.clicks)) return { at, type: 'pointer-leave' };
        if (inside && (independentCursor || (event.type === 'click' && effects.clicks) || (event.type === 'pointer' && (effects.zoom || effects.clicks)))) {
          return { at, type: event.type, x: Math.round(pointer.x * 10000) / 10000, y: Math.round(pointer.y * 10000) / 10000 };
        }
      } else if (event.type === 'shortcut' && effects.shortcuts) { label=event.label; labelUntil=performance.now()+1600; return { at, type: 'shortcut', label }; }
      else if (event.type === 'zoom' && effects.zoom) { zoomed=!zoomed; return { at, type: 'zoom' }; }
    };
    const annotate = (input: RecordingAnnotationInput) => {
      annotations.apply(input);
    };
    const draw = () => {
      if (video.videoWidth !== sourceSize.width || video.videoHeight !== sourceSize.height) throw new Error(t('录屏来源尺寸已变化，录制已停止；请重新选择区域'));
      const width = canvas.width, height = canvas.height, now = performance.now();
      rawContext?.drawImage(video,crop.x,crop.y,crop.width,crop.height,0,0,width,height);
      zoom += ((zoomed && inside ? 2 : 1)-zoom)*0.18;
      const viewport = zoomViewport(crop.width,crop.height,pointer,zoom);
      c.drawImage(video,crop.x+viewport.x,crop.y+viewport.y,viewport.width,viewport.height,0,0,width,height);
      if (arrow && inside) c.drawImage(arrow, (Math.min(width - 1, pointer.x * width) / width * crop.width - viewport.x) / viewport.width * width,
        (Math.min(height - 1, pointer.y * height) / height * crop.height - viewport.y) / viewport.height * height, 24, 24);
      while (clicks[0] && now-clicks[0].at>650) clicks.shift();
      for (const click of clicks) {
        const age=(now-click.at)/650, x=(click.point.x*crop.width-viewport.x)/viewport.width*width,y=(click.point.y*crop.height-viewport.y)/viewport.height*height;
        if (clickAppearance) {
          if (now - click.at >= 650) continue;
          const phase = clickAppearance.animation === 'static' ? 0 : Math.floor((now - click.at) * fps / 1000);
          let sprite = clickSprites.get(phase);
          if (!sprite) {
            sprite = document.createElement('canvas'); sprite.width = sprite.height = clickAppearance.diameter * 2 + 2;
            const context = sprite.getContext('2d');
            if (!context) throw new Error(t('无法创建点击外观画布'));
            const image = context.createImageData(sprite.width, sprite.height);
            image.data.set(recordingClickPixels(clickAppearance, phase * 1000 / fps)); context.putImageData(image, 0, 0);
            clickSprites.set(phase, sprite);
          }
          const px = Math.round((Math.min(width - 1, click.point.x * width) / width * crop.width - viewport.x) / viewport.width * width);
          const py = Math.round((Math.min(height - 1, click.point.y * height) / height * crop.height - viewport.y) / viewport.height * height);
          c.drawImage(sprite, px - sprite.width / 2, py - sprite.height / 2);
          continue;
        }
        c.save();c.globalAlpha=1-age;c.strokeStyle='#ffd54a';c.lineWidth=Math.max(3,width/350);
        c.beginPath();c.arc(x,y,(12+age*22)*Math.max(1,width/1000),0,Math.PI*2);c.stroke();c.restore();
      }
      if (camera) {
        if (cameraShape) {
          const margin = Math.max(8, Math.round(width * .02)), w = Math.max(40, Math.round(width * .23));
          const h = cameraShape === 'circle' ? Math.min(w, Math.round(height * .32)) : Math.min(Math.round(w * face.videoHeight / face.videoWidth), Math.round(height * .32));
          const targetWidth = cameraShape === 'circle' ? h : Math.min(w, Math.round(h * face.videoWidth / face.videoHeight));
          const layout = recordingCameraLayout({ x: effects.cameraCorner === 'right' ? width - targetWidth - margin : margin, y: height - h - margin, width: targetWidth, height: h },
            { width: face.videoWidth, height: face.videoHeight }, cameraShape), box = layout.box, crop = layout.crop;
          c.save(); c.beginPath();
          if (cameraShape === 'circle') c.arc(box.x + box.width / 2, box.y + box.height / 2, box.width / 2, 0, Math.PI * 2);
          else c.roundRect(box.x, box.y, box.width, box.height, cameraShape === 'rounded' ? Math.min(16, box.width / 8, box.height / 2) : 0);
          c.clip(); c.drawImage(face, crop.x, crop.y, crop.width, crop.height, box.x, box.y, box.width, box.height); c.restore();
        } else {
        const w=Math.max(40,Math.round(width*0.23)),h=Math.round(w*face.videoHeight/face.videoWidth);
        const maxH=height*0.32,ratio=Math.min(1,maxH/h),cw=w*ratio,ch=h*ratio,margin=Math.max(8,width*0.02);
        const x=effects.cameraCorner==='right'?width-cw-margin:margin,y=height-ch-margin;
        c.save();c.beginPath();c.roundRect(x,y,cw,ch,Math.min(16,cw/8));c.clip();
        c.drawImage(face,x,y,cw,ch);c.restore();
        c.strokeStyle='#ffffff';c.lineWidth=2;c.beginPath();c.roundRect(x,y,cw,ch,Math.min(16,cw/8));c.stroke();
        }
      }
      if (label && now<labelUntil) {
        if (shortcutAppearance) {
          c.font = `600 ${shortcutAppearance.size}px system-ui`;
          drawRecordingShortcut(c, shortcutAppearance, label, recordingShortcutBox({ width, height }, shortcutAppearance, c.measureText(label).width));
        } else {
        const size=Math.max(14,Math.round(width/40));c.font=`600 ${size}px system-ui`;
        const w=Math.min(width-16,c.measureText(label).width+24),x=(width-w)/2,y=height-size-28;
        c.fillStyle='#101c22dd';c.beginPath();c.roundRect(x,y,w,size+20,8);c.fill();
        c.fillStyle='#ffffff';c.textBaseline='middle';c.textAlign='center';c.fillText(label,width/2,y+(size+20)/2,w-12);
        }
      }
      drawRecordingAnnotations(c, annotations, width, height, now);
    };
    draw();
    output = new MediaStream([...canvas.captureStream(fps).getVideoTracks(),...desktop.getAudioTracks()]);
    if (raw) rawStream = new MediaStream([...raw.captureStream(fps).getVideoTracks(),...desktop.getAudioTracks()]);
    let ended = false;
    const fail = (error: Error) => {
      if (ended) return;
      ended=true;clearInterval(timer);failed(error);output?.getVideoTracks().forEach(t=>t.dispatchEvent(new Event('ended')));
    };
    const sourceEnded = () => fail(new Error(t('屏幕或摄像头来源已停止，录制将结束并保留已录画面')));
    for (const track of [...desktop.getVideoTracks(),...(camera?.getVideoTracks()??[])]) track.addEventListener('ended',sourceEnded);
    timer = setInterval(()=>{
      try {
        draw();
        // A static desktop can leave auto-capture without fresh frames. Ask
        // explicitly so the recorded clock still includes unchanged content.
        for (const track of windowsCapture ? [...(output?.getVideoTracks() ?? []), ...(rawStream?.getVideoTracks() ?? [])] : []) {
          if ('requestFrame' in track) (track as CanvasCaptureMediaStreamTrack).requestFrame();
        }
      } catch(error) { fail(error instanceof Error?error:new Error(String(error))); }
    },1000/fps);
    return { stream:output,rawStream,width,height,push,annotate,clearEffects:()=>{
      if (clickAppearance) clicks.length = 0;
      if (shortcutAppearance) { label = ''; labelUntil = 0; }
    },dispose:()=>{
      ended=true;clearInterval(timer);video.pause();face.pause();video.srcObject=null;face.srcObject=null;
      for (const track of [...desktop.getVideoTracks(),...(camera?.getVideoTracks()??[])]) track.removeEventListener('ended',sourceEnded);
      output?.getVideoTracks().forEach(track=>track.stop());
      rawStream?.getVideoTracks().forEach(track=>track.stop());
    } };
  } catch(error) {
    clearInterval(timer);output?.getVideoTracks().forEach(track=>track.stop());
    rawStream?.getVideoTracks().forEach(track=>track.stop());
    video.pause();face.pause();video.srcObject=null;face.srcObject=null;
    throw error;
  }
}
