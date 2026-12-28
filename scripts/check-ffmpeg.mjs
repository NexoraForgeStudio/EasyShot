import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Arch } from 'electron-builder';
import { join } from 'node:path';
import { ffmpegDirectory, verifyBuildEvidence } from './platform-resources.mjs';
const root = ffmpegDirectory(fileURLToPath(new URL('../', import.meta.url)));
const build = JSON.parse(await readFile(join(root, 'build.json'), 'utf8'));
if (build.platform !== process.platform || build.arch !== process.arch || !['darwin', 'win32'].includes(process.platform)) {
  throw new Error('Bundled conversion engine does not match this target. On Windows x64 run npm run build:ffmpeg.');
}
await verifyBuildEvidence(root, build, process.platform);
export async function converterStdout(binary, args) {
  const { stdout } = await promisify(execFile)(binary, args, { timeout: 15000 });
  return stdout;
}
export async function checkTemporalMixing(binary, run = converterStdout) {
  if (!/\btmix\b/.test(await run(binary, ['-hide_banner', '-filters']))) throw new Error('Bundled converter lacks tmix temporal mixing; run npm run build:ffmpeg before building or packaging.');
}
export async function checkAudioTempo(binary, run = converterStdout) {
  if (!/\batempo\b/.test(await run(binary, ['-hide_banner', '-filters']))) throw new Error('Bundled converter lacks atempo pitch-preserving tempo; run npm run build:ffmpeg before building or packaging.');
}
export async function checkVideoOrientation(binary, run = converterStdout) {
  const filters = await run(binary, ['-hide_banner', '-filters']);
  for (const name of ['transpose', 'hflip', 'vflip']) {
    if (!new RegExp(`\\b${name}\\b`).test(filters)) throw new Error(`Bundled converter lacks ${name} picture orientation; run npm run build:ffmpeg before building or packaging.`);
  }
}
export async function checkTimeReversal(binary, run = converterStdout) {
  const filters = await run(binary, ['-hide_banner', '-filters']);
  for (const name of ['reverse', 'areverse']) {
    if (!new RegExp(`\\b${name}\\b`).test(filters)) throw new Error(`Bundled converter lacks ${name} time reversal; run npm run build:ffmpeg before building or packaging.`);
  }
}
export async function checkPictureAdjust(binary, run = converterStdout) {
  const filters = await run(binary, ['-hide_banner', '-filters']);
  if (/\beq\b/.test(filters)) throw new Error('Bundled converter ships the GPL-only eq filter; the recording grade uses LGPL lut/hue/colorchannelmixer instead.');
  for (const name of ['lut', 'hue', 'colorchannelmixer']) {
    if (!new RegExp(`\\b${name}\\b`).test(filters)) throw new Error(`Bundled converter lacks ${name} picture grading; run npm run build:ffmpeg before building or packaging.`);
  }
}
export async function checkPictureEffects(binary, run = converterStdout) {
  const filters = await run(binary, ['-hide_banner', '-filters']);
  if (/\bboxblur\b/.test(filters)) throw new Error('Bundled converter ships the GPL-only boxblur filter; picture smoothing uses LGPL gblur instead.');
  for (const name of ['colorkey', 'blend', 'gblur', 'alphamerge']) {
    if (!new RegExp(`\\b${name}\\b`).test(filters)) throw new Error(`Bundled converter lacks ${name} picture effects; run npm run build:ffmpeg before building or packaging.`);
  }
}
export async function checkAudioDenoise(binary, run = converterStdout) {
  if (!/\bafftdn\b/.test(await run(binary, ['-hide_banner', '-filters']))) throw new Error('Bundled converter lacks afftdn noise reduction; run npm run build:ffmpeg before building or packaging.');
}
export async function checkVideoFade(binary, run = converterStdout) {
  if (!/\bfade\b/.test(await run(binary, ['-hide_banner', '-filters']))) throw new Error('Bundled converter lacks fade animation; run npm run build:ffmpeg before building or packaging.');
}
export async function checkMp3Encoding(binary, run = converterStdout) {
  const encoders = await run(binary, ['-hide_banner', '-encoders']);
  const muxers = await run(binary, ['-hide_banner', '-muxers']);
  if (!/\blibmp3lame\b/.test(encoders) || !/^\s*E\s+mp3\s+/m.test(muxers)) throw new Error('Bundled converter lacks MP3 encoding; run npm run build:ffmpeg before building or packaging.');
}
const converter = join(root, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
const { stdout: configuration, stderr: configurationErrors } = await promisify(execFile)(converter, ['-buildconf']);
if (/--enable-(?:gpl|nonfree)\b/.test(configuration + configurationErrors)) throw new Error('Refusing GPL/nonfree FFmpeg.');
const { stdout: encoders } = await promisify(execFile)(converter, ['-hide_banner', '-encoders']);
const h264Encoder = process.platform === 'win32' ? 'h264_mf' : 'h264_videotoolbox';
if (!new RegExp(`\\b${h264Encoder}\\b`).test(encoders)) throw new Error(`Bundled converter lacks ${h264Encoder}.`);
await checkTemporalMixing(converter);
await checkAudioTempo(converter);
await checkVideoOrientation(converter);
await checkTimeReversal(converter);
await checkPictureAdjust(converter);
await checkPictureEffects(converter);
await checkAudioDenoise(converter);
await checkVideoFade(converter);
await checkMp3Encoding(converter);
export default async function checkPackage(context) {
  if (context.electronPlatformName !== build.platform || Arch[context.arch] !== build.arch) {
    throw new Error(`Refusing to package ${build.platform}/${build.arch} conversion engine for ${context.electronPlatformName}/${Arch[context.arch]}`);
  }
  await verifyBuildEvidence(root, build, context.electronPlatformName);
}
