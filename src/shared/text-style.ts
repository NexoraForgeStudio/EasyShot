import { parseColor } from './colors.ts';
import type { TextStyle, TextVisual } from './model.js';

export const textVisuals: { value: TextVisual; label: string }[] = [
  { value: 'plain', label: '默认（现有样式）' }, { value: 'bold', label: '加粗' }, { value: 'italic', label: '斜体' },
  { value: 'underline', label: '下划线' }, { value: 'outline', label: '描边' },
  { value: 'shadow', label: '投影' }, { value: 'label', label: '对比底色标签' },
];

export function parseTextVisual(value: unknown): TextVisual {
  const visual = textVisuals.find(item => item.value === value);
  if (!visual) throw new Error('文字视觉样式无效');
  return visual.value;
}

export function textVisualMetrics(size: number, visual: TextVisual = 'plain'): { inset: number; extraWidth: number; extraHeight: number } {
  parseTextVisual(visual);
  if (!Number.isFinite(size) || size <= 0) throw new Error('文字视觉字号无效');
  const inset = size * (visual === 'italic' || visual === 'label' ? 0.25 : visual === 'outline' ? 0.1 : 0);
  return { inset, extraWidth: inset * 2 + (visual === 'shadow' ? size * 0.12 : 0),
    extraHeight: inset * 2 + (visual === 'underline' ? size * 0.2 : visual === 'shadow' ? size * 0.12 : 0) };
}

export const maxTextPresets = 20;

export function parseTextStyle(value: unknown): TextStyle {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !('color' in value) || !('fontSize' in value) ||
      Object.keys(value).some(key => key !== 'color' && key !== 'fontSize')) {
    throw new Error('文字样式仅支持颜色和字号');
  }
  const color = parseColor(value.color), fontSize = value.fontSize;
  if (typeof fontSize !== 'number' || !Number.isFinite(fontSize) || fontSize < 16 || fontSize > 320) {
    throw new Error('文字字号必须为 16 至 320 像素');
  }
  return { color, fontSize };
}
