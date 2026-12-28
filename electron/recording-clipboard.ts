import { stat } from 'node:fs/promises';
import { extname, isAbsolute } from 'node:path';

export async function copyRecordingFile(
  path: string,
  platform: string,
  writers: { mac: (path: string) => Promise<void>; windows: (path: string) => Promise<void> },
): Promise<void> {
  if (!['darwin', 'win32'].includes(platform)) throw new Error('当前系统不支持录屏文件复制，请另存或拖出文件');
  if (!isAbsolute(path) || path.includes('\0') || !['.webm', '.mp4', '.mov', '.m4v'].includes(extname(path).toLowerCase())) {
    throw new Error('无效的录屏文件路径');
  }
  if (!(await stat(path)).isFile()) throw new Error('录屏文件不存在或不是普通文件');
  await (platform === 'win32' ? writers.windows : writers.mac)(path);
}
