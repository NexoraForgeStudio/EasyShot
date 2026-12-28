import { t } from './shared/messages';

function unwrap<T>(result: import('./shared/model').Result<T>): T { if (!result.ok) throw new Error(result.error); return result.value; }

export async function cleanRecordingScreen(sourceId: string, fps: 15 | 30 | 60, failed: (error: Error) => void, cursorFree = false) {
  const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
  if (!context) throw new Error(t('无法创建屏幕预览画布'));
  let closed = false, stream: MediaStream | undefined;
  let resolveReady: () => void = () => {}, rejectReady: (error: Error) => void = () => {};
  const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  void ready.catch(() => {});
  const off = window.easyshot.onRecordingScreenFrame(bytes => {
    void (async () => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], { type: 'image/jpeg' }));
      try {
        if (closed) return;
        if (bitmap.width > 8192 || bitmap.height > 8192 || bitmap.width * bitmap.height > 16_000_000) throw new Error(t('屏幕预览尺寸超过上限'));
        if (stream && (canvas.width !== bitmap.width || canvas.height !== bitmap.height)) throw new Error(t('录制屏幕尺寸已变化，请重新选择来源'));
        canvas.width = bitmap.width; canvas.height = bitmap.height;
        context.drawImage(bitmap, 0, 0); resolveReady();
      } finally { bitmap.close(); }
      if (!closed) unwrap(await window.easyshot.nextRecordingScreenFrame());
    })().catch(error => {
      if (closed) return;
      const failure = error instanceof Error ? error : new Error(String(error));
      rejectReady(failure); failed(failure);
    });
  });
  const dispose = () => { closed = true; off(); stream?.getTracks().forEach(track => track.stop()); };
  try {
    unwrap(await window.easyshot.beginRecordingScreen(sourceId, fps, cursorFree));
    await ready;
    stream = canvas.captureStream(fps);
    return { stream, dispose };
  } catch (error) { dispose(); throw error; }
}

export async function recordingCameraMonitor(stream: MediaStream, visible: () => boolean, failed: (error: Error) => void) {
  const video = document.createElement('video'); video.muted = true; video.playsInline = true; video.srcObject = stream;
  try { await video.play(); } catch (error) { video.srcObject = null; throw error; }
  if (!video.videoWidth || !video.videoHeight) { video.pause(); video.srcObject = null; throw new Error(t('摄像头没有可用监看画面')); }
  const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = Math.max(1, Math.round(320 * video.videoHeight / video.videoWidth));
  const context = canvas.getContext('2d');
  if (!context) { video.pause(); video.srcObject = null; throw new Error(t('无法创建人像监看')); }
  let closed = false, busy = false;
  const timer = setInterval(() => {
    if (closed || busy || !visible()) return;
    busy = true;
    void (async () => {
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8));
      if (!blob) throw new Error(t('人像监看帧编码失败'));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (!closed && visible()) unwrap(await window.easyshot.updateRecordingCamera(bytes));
    })().catch(error => { if (!closed) failed(error instanceof Error ? error : new Error(String(error))); }).finally(() => { busy = false; });
  }, 80);
  return {
    ratio: video.videoWidth / video.videoHeight,
    dispose: () => { closed = true; clearInterval(timer); video.pause(); video.srcObject = null; },
  };
}
