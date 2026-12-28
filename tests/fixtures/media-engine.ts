import { join, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ffmpegResourcePath } from '../../electron/native-platform.ts';

const exec = promisify(execFile);
const onWindows = process.platform === 'win32';
const mediaEngineRoot = ffmpegResourcePath(resolve('vendor'), false);

export const ffmpeg = join(mediaEngineRoot, onWindows ? 'ffmpeg.exe' : 'ffmpeg');
export const ffprobe = join(mediaEngineRoot, onWindows ? 'ffprobe.exe' : 'ffprobe');
export const h264Encoder = onWindows ? 'h264_mf' : 'h264_videotoolbox';

async function buildMetadata(): Promise<{ configure?: string[] }> {
  return JSON.parse(await readFile(join(mediaEngineRoot, 'build.json'), 'utf8')) as { configure?: string[] };
}

/**
 * The configure flags actually in force. The macOS recipe records them; a prebuilt engine reports its
 * own, so the LGPL posture is read from the bytes that ship rather than from a recipe file.
 */
export async function engineConfigureFlags(): Promise<string[]> {
  const build = await buildMetadata();
  if (Array.isArray(build.configure)) return build.configure;
  const { stdout } = await exec(ffmpeg, ['-buildconf']);
  return stdout.split('\n').flatMap(line => line.trim().split(/\s+/).filter(token => token.startsWith('--')));
}

export async function runEngine(args: string[]): Promise<string> {
  return (await exec(ffmpeg, ['-hide_banner', ...args])).stdout;
}

/** A generated converter stub: reports the lists the caller supplies, never spawns a shell. */
export function fakeConverterOutput(lists: Record<string, string>) {
  return async (_binary: string, args: string[]) => {
    const key = args[1] as string;
    if (!(key in lists)) throw new Error(`fake engine has no output for ${key}`);
    return lists[key];
  };
}
