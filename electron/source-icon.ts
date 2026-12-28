// The icon a window row shows, reduced to the pixels it can actually display.
//
// desktopCapturer hands back the app's artwork at its natural size — one 1024×1024
// icon is a 255 KB data URL, and a list of eight of them was most of the payload the
// recorder had to parse before it could draw a card. Rows draw the icon at 14–20 CSS
// px, so 48 px covers a 3× display with headroom and lands around 1 KB.
export const sourceIconPixels = 48;

/** The bits of NativeImage this needs, so the sizing rule can be tested without Electron. */
export interface IconImage {
  getSize(): { width: number; height: number };
  isEmpty(): boolean;
  resize(options: { width: number; height: number; quality: 'best' }): { toDataURL(): string };
  toDataURL(): string;
}

export function sourceIconDataUrl(icon: IconImage | undefined): string | undefined {
  if (!icon || icon.isEmpty()) return undefined;
  const { width, height } = icon.getSize();
  const longest = Math.max(width, height);
  // Never grow: a 16 px icon scaled up is blurrier than the icon the OS gave us.
  if (longest <= sourceIconPixels) return icon.toDataURL();
  const scale = sourceIconPixels / longest;
  return icon.resize({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    quality: 'best',
  }).toDataURL();
}
