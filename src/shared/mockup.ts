import type { MockupStyle } from './model.ts';

export interface MockupPreset {
  id: string;
  name: string;
  rotationX: number;
  rotationY: number;
  rotationZ: number;
  perspective: number;
}

export const mockupPresets: readonly MockupPreset[] = [
  { id: 'flat', name: 'Flat', rotationX: 0, rotationY: 0, rotationZ: 0, perspective: 0.5 },
  { id: 'left-tilt', name: 'Left Tilt', rotationX: 0, rotationY: -15, rotationZ: 0, perspective: 0.5 },
  { id: 'right-tilt', name: 'Right Tilt', rotationX: 0, rotationY: 15, rotationZ: 0, perspective: 0.5 },
  { id: 'top-view', name: 'Top View', rotationX: 15, rotationY: 0, rotationZ: 0, perspective: 0.4 },
  { id: 'isometric-left', name: 'Isometric Left', rotationX: 12, rotationY: -20, rotationZ: 0, perspective: 0.3 },
  { id: 'isometric-right', name: 'Isometric Right', rotationX: 12, rotationY: 20, rotationZ: 0, perspective: 0.3 },
  { id: 'hero-shot', name: 'Hero Shot', rotationX: 8, rotationY: -25, rotationZ: 2, perspective: 0.25 },
  { id: 'dramatic', name: 'Dramatic', rotationX: 20, rotationY: -30, rotationZ: 5, perspective: 0.2 },
];

export const defaultMockup: MockupStyle = {
  presetId: 'flat',
  rotationX: 0,
  rotationY: 0,
  rotationZ: 0,
  perspective: 0.5,
};

export function mockupForPreset(preset: MockupPreset): MockupStyle {
  return {
    presetId: preset.id,
    rotationX: preset.rotationX,
    rotationY: preset.rotationY,
    rotationZ: preset.rotationZ,
    perspective: preset.perspective,
  };
}

export function parseMockupStyle(value: unknown): MockupStyle {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('样机设置格式无效');
  const source = value as Record<string, unknown>;
  if (Object.keys(source).some(key => !['presetId', 'rotationX', 'rotationY', 'rotationZ', 'perspective'].includes(key))) {
    throw new Error('样机设置包含未知字段');
  }
  if (typeof source.presetId !== 'string' || !/^[a-z0-9-]{1,40}$/.test(source.presetId)) throw new Error('样机预设标识无效');
  const finite = (input: unknown, min: number, max: number, label: string) => {
    if (typeof input !== 'number' || !Number.isFinite(input) || input < min || input > max) throw new Error(`${label}超出允许范围`);
    return input;
  };
  return {
    presetId: source.presetId,
    rotationX: finite(source.rotationX, -45, 45, '样机水平旋转'),
    rotationY: finite(source.rotationY, -45, 45, '样机垂直旋转'),
    rotationZ: finite(source.rotationZ, -180, 180, '样机平面旋转'),
    perspective: finite(source.perspective, 0.1, 1, '样机透视'),
  };
}
