import type { RecordingProjectSource } from './shared/model';

function mediaUrl(id: string, role: 'master' | 'screen') {
  return `easyshot-media://recording/${id}${role === 'screen' ? '/screen' : ''}`;
}
function frameCount(durationMs: number) { return Math.min(12, Math.max(3, Math.ceil(durationMs / 1000))); }
async function extract(url: string, durationMs: number, count: number, signal: AbortSignal, preserveAspect = false): Promise<{ at: number; dataUrl: string }[]> {
  const video = document.createElement('video');video.muted = true;video.preload = 'auto';video.crossOrigin = 'anonymous';
  const canvas = document.createElement('canvas');canvas.width = 160;canvas.height = 90;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法创建时间线缩略图画布');
  const wait = (event: 'loadeddata' | 'seeked', action: () => void) => new Promise<void>((resolve, reject) => {
    const clear = () => { clearTimeout(timer);video.removeEventListener(event, ready);video.removeEventListener('error', failed);signal.removeEventListener('abort', abort); };
    const ready = () => { clear();resolve(); };
    const failed = () => { clear();reject(new Error('时间线缩略图读取失败，请重试')); };
    const abort = () => { clear();reject(new DOMException('Thumbnail request cancelled', 'AbortError')); };
    const timer = setTimeout(failed, 15000);
    video.addEventListener(event, ready, { once: true });video.addEventListener('error', failed, { once: true });signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();else action();
  });
  try {
    await wait('loadeddata', () => { video.src = url;video.load(); });
    if (!video.videoWidth || !video.videoHeight) throw new Error('录屏没有可用的缩略图画面');
    if (preserveAspect) {
      const scale = Math.min(1, 320 / video.videoWidth, 232 / video.videoHeight);
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    }
    const result: { at: number; dataUrl: string }[] = [];
    for (let i = 0; i < count; i++) {
      const at = Math.min(Math.max(0, durationMs - 100), preserveAspect ? Math.min(1000, Math.round(durationMs * 0.1)) : Math.round(i * durationMs / count));
      if (Math.abs(video.currentTime * 1000 - at) > 1) await wait('seeked', () => { video.currentTime = at / 1000; });
      const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight), width = video.videoWidth * scale, height = video.videoHeight * scale;
      context.fillStyle = '#102027';context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(video, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
      result.push({ at, dataUrl: preserveAspect ? canvas.toDataURL('image/jpeg', 0.8) : canvas.toDataURL('image/png') });
    }
    return result;
  } finally { video.pause();video.removeAttribute('src');video.load(); }
}
let posterPending: Promise<unknown> = Promise.resolve();
export function recordingPoster(id: string, source: 'master' | 'screen', durationMs: number, signal: AbortSignal): Promise<string> {
  const result = posterPending.then(async () => {
    if (signal.aborted) throw new DOMException('Thumbnail request cancelled', 'AbortError');
    return (await extract(mediaUrl(id, source), durationMs, 1, signal, true))[0].dataUrl;
  });
  posterPending = result.catch(() => undefined);
  return result;
}
export async function recordingThumbnails(id: string, source: 'master' | 'screen', durationMs: number, signal: AbortSignal, sources?: readonly RecordingProjectSource[]): Promise<{ at: number; dataUrl: string }[]> {
  if (!sources?.length) return extract(mediaUrl(id, source), durationMs, frameCount(durationMs), signal);
  const total = sources.reduce((sum, member) => sum + member.durationMs, 0), base = frameCount(total), result: { at: number; dataUrl: string }[] = [];
  let offset = 0;
  // Every pinned member contributes at least one frame so the join is visible in the strip.
  for (const member of sources) {
    const count = Math.max(1, Math.min(4, Math.round(base * member.durationMs / total)));
    const frames = await extract(mediaUrl(member.id, member.role), member.durationMs, count, signal);
    result.push(...frames.map(frame => ({ ...frame, at: offset + frame.at })));
    offset += member.durationMs;
  }
  return result;
}
