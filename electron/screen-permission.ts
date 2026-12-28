export async function openScreenPermissionSettings(platform: string, openExternal: (url: string) => Promise<void>): Promise<void> {
  if (platform !== 'darwin') throw new Error('屏幕录制设置跳转仅支持 macOS');
  await openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
}

export async function openInputPermissionSettings(platform: string, openExternal: (url: string) => Promise<void>): Promise<void> {
  if (platform !== 'darwin') throw new Error('输入监控设置跳转仅支持 macOS');
  await openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent');
}

export async function openAccessibilityPermissionSettings(platform: string, openExternal: (url: string) => Promise<void>): Promise<void> {
  if (platform !== 'darwin') throw new Error('辅助功能设置跳转仅支持 macOS');
  await openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
}

export async function openMediaPermissionSettings(platform: string, permission: unknown, openExternal: (url: string) => Promise<void>): Promise<void> {
  if (permission !== 'microphone' && permission !== 'camera') throw new Error('无效的音视频权限类型');
  if (platform === 'win32') {
    await openExternal(permission === 'microphone' ? 'ms-settings:privacy-microphone' : 'ms-settings:privacy-webcam');
    return;
  }
  if (platform !== 'darwin') throw new Error('音视频权限设置跳转仅支持 macOS');
  const pane = permission === 'microphone' ? 'Microphone' : 'Camera';
  await openExternal(`x-apple.systempreferences:com.apple.preference.security?Privacy_${pane}`);
}
