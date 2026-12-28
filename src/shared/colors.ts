export const maxFavoriteColors = 24;

export function parseColor(value: unknown): string {
  if (typeof value !== 'string' || !/^#[a-f0-9]{6}$/i.test(value)) throw new Error('颜色必须是 #RRGGBB 格式');
  return value.toLowerCase();
}

export function contrastColor(value: string): '#000000' | '#ffffff' {
  const color = parseColor(value);
  const components = [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16) / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return components[0] * 0.2126 + components[1] * 0.7152 + components[2] * 0.0722 > 0.179 ? '#000000' : '#ffffff';
}

export interface ScreenEyeDropper {
  new(): { open(options: { signal: AbortSignal }): Promise<{ sRGBHex: string }> };
}

export async function pickScreenColor(Picker: ScreenEyeDropper | undefined, signal: AbortSignal): Promise<string | null> {
  if (!Picker) throw new Error('当前运行环境不支持屏幕取色，请使用颜色输入框');
  if (signal.aborted) return null;
  try {
    const result = await new Picker().open({ signal });
    return signal.aborted ? null : parseColor(result.sRGBHex);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') return null;
    throw error;
  }
}
