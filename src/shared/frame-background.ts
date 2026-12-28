import type { BlurEffect, FrameStyle } from './model.js';
import { blurEffectSpecs, blurRadius } from './frame-blur.ts';

export function drawFrameBackground(context: CanvasRenderingContext2D, frame: FrameStyle, image?: HTMLImageElement): void {
  const { width, height } = context.canvas;
  if (frame.background === 'solid') { context.fillStyle = frame.color;context.fillRect(0, 0, width, height); }
  if (frame.background === 'image' && image) {
    const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
    const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
    context.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
  }
  // A blurred frame still paints its palette gradient as the base coat: this function runs stringified in
  // the recording renderer, where the real blur comes from the FFmpeg graph, and the gradient keeps that
  // file opaque if the graph ever misses.
  if (frame.background !== 'gradient' && frame.background !== 'wallpaper' && frame.background !== 'blurred') return;
  const gradient = context.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, frame.color);gradient.addColorStop(1, frame.colorEnd);
  context.fillStyle = gradient;context.fillRect(0, 0, width, height);
  if (frame.background !== 'wallpaper' || !frame.wallpaper) return;
  // Everything this art needs stays inside the function: the recording renderer stringifies it into a
  // fresh window, where module-scope helpers would not exist.
  const wallpaper = frame.wallpaper, short = Math.min(width, height);
  const channels = (color: string) => [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));
  const tint = (color: string, target: string, amount: number) => {
    const from = channels(color), to = channels(target);
    return from.map((value, index) => Math.round(value + (to[index] - value) * amount));
  };
  const paint = (color: number[], alpha = 1) => `rgba(${color[0]},${color[1]},${color[2]},${alpha})`;
  const mix = (color: string, target: string, amount: number) => paint(tint(color, target, amount));
  const noise = (seed: number) => { const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453; return value - Math.floor(value); };
  const glow = (x: number, y: number, radius: number, color: string, alpha: number) => {
    const radial = context.createRadialGradient(x, y, 0, x, y, radius);
    radial.addColorStop(0, paint(tint(color, '#ffffff', 0.4), alpha));
    radial.addColorStop(0.62, paint(tint(color, '#ffffff', 0.16), alpha * 0.42));
    radial.addColorStop(1, paint(tint(color, '#ffffff', 0.16), 0));
    return radial;
  };
  context.save();
  if (wallpaper === 'blueprint') {
    const step = Math.max(16, Math.round(short / 12));
    context.strokeStyle = '#ffffff30';context.lineWidth = 1;context.beginPath();
    for (let x = 0.5; x < width; x += step) { context.moveTo(x, 0);context.lineTo(x, height); }
    for (let y = 0.5; y < height; y += step) { context.moveTo(0, y);context.lineTo(width, y); }
    context.stroke();
  } else if (wallpaper === 'nebula') {
    for (let i = 0; i < 7; i++) {
      const x = width * (0.1 + noise(i) * 0.8), y = height * (0.1 + noise(i + 9) * 0.8);
      context.fillStyle = glow(x, y, short * (0.24 + noise(i + 21) * 0.34), i % 2 ? frame.colorEnd : frame.color, 0.5);
      context.fillRect(0, 0, width, height);
    }
    context.fillStyle = '#ffffffb0';
    for (let i = 0; i < 44; i++) {
      const radius = Math.max(0.6, short * 0.0035 * (0.4 + noise(i + 44)));
      context.beginPath(); context.arc(width * noise(i + 61), height * noise(i + 97), radius, 0, Math.PI * 2); context.fill();
    }
  } else if (wallpaper === 'sunset') {
    // The picture card covers the middle, so the sun sits in the lower-right margin where it stays visible.
    const sunX = width * 0.82, sunY = height * 0.88, radius = short * 0.12;
    for (let i = 0; i < 6; i++) {
      context.fillStyle = mix(frame.colorEnd, '#000000', 0.15);
      context.globalAlpha = 0.22 - i * 0.03;
      context.fillRect(0, height * (0.78 + i * 0.03), width, height * 0.009);
    }
    context.globalAlpha = 1;
    context.fillStyle = glow(sunX, sunY, short * 0.9, frame.color, 0.7);
    context.fillRect(0, 0, width, height);
    context.fillStyle = mix(frame.color, '#ffffff', 0.7);
    context.beginPath(); context.arc(sunX, sunY, radius, 0, Math.PI * 2); context.fill();
  } else if (wallpaper === 'lagoon') {
    context.fillStyle = glow(width * 0.74, height * 0.28, short * 0.7, frame.color, 0.5);
    context.fillRect(0, 0, width, height);
    context.lineWidth = Math.max(1.5, short * 0.011);
    for (let i = 1; i <= 7; i++) {
      context.beginPath();
      context.arc(width * 0.3, height * 1.04, short * (0.16 + i * 0.135), Math.PI * 1.04, Math.PI * 1.96);
      context.strokeStyle = paint(tint(frame.colorEnd, '#ffffff', 0.4), 0.3 - i * 0.03);
      context.stroke();
    }
  } else if (wallpaper === 'forest') {
    for (let i = 0; i < 7; i++) {
      const left = width * (0.04 + i * 0.145 + noise(i) * 0.03), spread = short * 0.1;
      const beam = context.createLinearGradient(left, 0, left + spread, height);
      beam.addColorStop(0, mix(frame.colorEnd, '#ffffff', 0.5));
      beam.addColorStop(0.45, paint(tint(frame.colorEnd, '#ffffff', 0.35), 0.24));
      beam.addColorStop(1, paint(tint(frame.colorEnd, '#ffffff', 0.2), 0));
      context.fillStyle = beam;
      context.beginPath();
      context.moveTo(left, 0); context.lineTo(left + spread * 0.5, 0);
      context.lineTo(left + spread * 2.2, height); context.lineTo(left + spread * 1.2, height);
      context.closePath(); context.fill();
    }
    const floor = context.createLinearGradient(0, height * 0.55, 0, height);
    floor.addColorStop(0, '#00000000'); floor.addColorStop(1, '#00000066');
    context.fillStyle = floor; context.fillRect(0, 0, width, height);
  } else if (wallpaper === 'midnight') {
    for (let i = 0; i < 26; i++) {
      const x = width * noise(i * 3 + 1), y = height * noise(i * 7 + 2), radius = short * (0.03 + noise(i * 5 + 3) * 0.13);
      context.fillStyle = glow(x, y, radius, i % 3 ? frame.colorEnd : '#ffffff', 0.34);
      context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    }
  } else if (wallpaper === 'blossom') {
    for (let i = 0; i < 5; i++) {
      const x = width * (0.08 + i * 0.21 + noise(i) * 0.05), y = height * (0.12 + noise(i + 4) * 0.74);
      context.fillStyle = glow(x, y, short * (0.3 + noise(i + 8) * 0.26), frame.color, 0.62);
      context.fillRect(0, 0, width, height);
    }
    const petal = paint(tint(frame.colorEnd, '#ffffff', 0.4), 0.5);
    context.fillStyle = petal;
    for (let i = 0; i < 22; i++) {
      const x = width * noise(i + 30), y = height * noise(i + 70);
      const radius = Math.max(1, short * 0.006 * (0.5 + noise(i + 12)));
      context.beginPath(); context.ellipse(x, y, radius * 1.7, radius, noise(i + 5) * Math.PI, 0, Math.PI * 2); context.fill();
    }
  } else {
    for (let i = 0; i < 5; i++) {
      context.fillStyle = i % 2 ? '#ffffff18' : '#00000012';context.beginPath();
      context.moveTo(0, height * (0.12 + i * 0.18));
      context.bezierCurveTo(width * 0.3, height * (wallpaper === 'dunes' ? -0.2 + i * 0.16 : 0.9),
        width * 0.65, height * (wallpaper === 'dunes' ? 1.1 : -0.25 + i * 0.12), width, height * (0.24 + i * 0.16));
      context.lineTo(width, height);context.lineTo(0, height);context.closePath();context.fill();
    }
  }
  context.restore();
}
export function drawBlurredBackground(context: CanvasRenderingContext2D, frame: FrameStyle, source: CanvasImageSource,
  sourceWidth: number, sourceHeight: number): void {
  const effect: BlurEffect = frame.blur ?? 'soft', spec = blurEffectSpecs[effect];
  const { width, height } = context.canvas;
  const radius = blurRadius(effect, height);
  // Blur cost grows with area, so the cover backdrop is rendered small; the upscale hides the loss.
  const downscale = Math.min(1, 480 / Math.max(width, height));
  const sampleWidth = Math.max(1, Math.round(width * downscale)), sampleHeight = Math.max(1, Math.round(height * downscale));
  const blur = Math.max(1, radius * downscale), bleed = Math.ceil(blur * 2);
  const sample = context.canvas.ownerDocument.createElement('canvas');
  sample.width = sampleWidth + bleed * 2; sample.height = sampleHeight + bleed * 2;
  try {
    const draw = sample.getContext('2d');
    if (!draw) throw new Error('无法创建模糊背景画布');
    // Sampling past the canvas edge keeps the blur from fading to transparent at the frame border.
    const cover = Math.max(sample.width / sourceWidth, sample.height / sourceHeight);
    const drawnWidth = sourceWidth * cover, drawnHeight = sourceHeight * cover;
    draw.filter = `blur(${blur}px) saturate(${spec.saturation}) brightness(${1 + spec.brightness})`;
    draw.drawImage(source, (sample.width - drawnWidth) / 2, (sample.height - drawnHeight) / 2, drawnWidth, drawnHeight);
    context.save();
    context.imageSmoothingQuality = 'high';
    context.drawImage(sample, -bleed / downscale, -bleed / downscale, sample.width / downscale, sample.height / downscale);
    context.restore();
  } finally { sample.width = 0; sample.height = 0; }
  context.save();
  context.globalAlpha = spec.tintOpacity;
  context.fillStyle = spec.tint;
  context.fillRect(0, 0, width, height);
  context.restore();
}
export function applyFrameShadow(context: CanvasRenderingContext2D, frame: FrameStyle): void {
  if (frame.shadow === 'none') return;
  context.shadowColor = frame.shadow === 'soft' ? '#00000040' : '#00000070';
  context.shadowBlur = frame.shadow === 'soft' ? 16 : 32;
  context.shadowOffsetY = frame.shadow === 'soft' ? 6 : 12;
}
