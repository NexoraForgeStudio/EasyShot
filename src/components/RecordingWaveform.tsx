import { useEffect, useRef, useState } from 'react';
import { recordingWaveform } from '../recording-waveform';
import { t } from '../shared/messages';

export function RecordingWaveform({ url, label }: { url: string; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let canceled = false;
    setFailed(false);
    recordingWaveform(url).then(peaks => {
      if (canceled) return;
      const element = canvas.current;
      if (!element) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1), width = Math.max(1, element.clientWidth), height = Math.max(1, element.clientHeight);
      element.width = Math.round(width * dpr);element.height = Math.round(height * dpr);
      const context = element.getContext('2d');
      if (!context) return;
      context.scale(dpr, dpr);context.clearRect(0, 0, width, height);
      context.fillStyle = 'rgba(113, 210, 191, .78)';
      const step = width / peaks.length;
      for (let index = 0; index < peaks.length; index++) {
        const amplitude = Math.max(0.04, peaks[index]) * height * .43;
        context.fillRect(index * step, height / 2 - amplitude, Math.max(1, step * .62), amplitude * 2);
      }
    }).catch(() => { if (!canceled) setFailed(true); });
    return () => { canceled = true; };
  }, [url]);
  return <canvas ref={canvas} className="studio-audio-wave" aria-label={label} title={failed ? t('波形生成失败，音频仍可试听') : label} />;
}
