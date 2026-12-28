const cache = new Map<string, Promise<number[]>>();

/** Decode the local project audio once and retain normalized peaks for timeline waveform drawing. */
export function recordingWaveform(url: string, bars = 480): Promise<number[]> {
  const key = `${url}#${bars}`, cached = cache.get(key);
  if (cached) return cached;
  const task = (async () => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`音频波形读取失败：HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    const context = new OfflineAudioContext(1, 1, 48000);
    const audio = await context.decodeAudioData(bytes);
    const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
    if (!channels.length || !audio.length) throw new Error('音频素材没有可绘制的采样');
    const peaks = new Array<number>(bars).fill(0), stride = Math.max(1, Math.floor(audio.length / bars));
    for (let bar = 0; bar < bars; bar++) {
      const start = bar * stride, end = Math.min(audio.length, start + stride);
      let peak = 0;
      for (const channel of channels) for (let index = start; index < end; index++) peak = Math.max(peak, Math.abs(channel[index]));
      peaks[bar] = peak;
    }
    const maximum = Math.max(...peaks);
    if (!(maximum > 0)) throw new Error('音频素材没有可绘制的有效波形');
    return peaks.map(value => value / maximum);
  })();
  cache.set(key, task);
  task.catch(() => cache.delete(key));
  return task;
}
