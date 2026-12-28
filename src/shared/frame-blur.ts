import type { BlurEffect } from './model.js';

export const blurEffects: readonly BlurEffect[] = ['soft', 'frosted', 'vivid', 'dim'];

export const blurEffectNames: Record<BlurEffect, string> = { soft: '轻柔模糊', frosted: '磨砂玻璃', vivid: '鲜艳提亮', dim: '暗调压暗' };

export interface BlurEffectSpec {
  /** Blur radius at a 900px-tall backdrop; taller exports scale it with the canvas. */
  radius: number;
  saturation: number;
  /** -1 to 1, added on top of the picture's own brightness. */
  brightness: number;
  tint: string;
  tintOpacity: number;
}

export const blurEffectSpecs: Record<BlurEffect, BlurEffectSpec> = {
  soft: { radius: 18, saturation: 1, brightness: 0, tint: '#ffffff', tintOpacity: 0.08 },
  frosted: { radius: 30, saturation: 0.85, brightness: 0.06, tint: '#ffffff', tintOpacity: 0.28 },
  vivid: { radius: 22, saturation: 1.35, brightness: 0.02, tint: '#ff9f0a', tintOpacity: 0.1 },
  dim: { radius: 24, saturation: 0.9, brightness: -0.06, tint: '#000000', tintOpacity: 0.24 },
};

export function parseBlurEffect(value: unknown): BlurEffect {
  const effect = blurEffects.find(candidate => candidate === value);
  if (!effect) throw new Error('模糊背景类型无效');
  return effect;
}

/** Both render chains blur the same way: one radius for every output size, measured against a 900px backdrop. */
export function blurRadius(effect: BlurEffect, backdropHeight: number): number {
  return Math.max(4, Math.round(blurEffectSpecs[effect].radius * backdropHeight / 900));
}
