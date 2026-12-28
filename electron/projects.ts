import { readFile, stat } from 'node:fs/promises';
import { writeAtomic } from './atomic-file.ts';
import { maxProjectBytes, parseProject } from '../src/shared/project.ts';
import type { ProjectFile } from '../src/shared/model.js';

export async function readProject(path: string): Promise<ProjectFile> {
  if ((await stat(path)).size > maxProjectBytes) throw new Error('项目文件超过 75 MB');
  const bytes = await readFile(path);
  if (bytes.length > maxProjectBytes) throw new Error('项目文件超过 75 MB');
  let value: unknown;
  try { value = JSON.parse(bytes.toString('utf8')); }
  catch { throw new Error('项目文件不是有效的 JSON，无法打开'); }
  return parseProject(value);
}

export async function writeProject(path: string, value: unknown): Promise<void> {
  const text = JSON.stringify(parseProject(value));
  if (Buffer.byteLength(text) > maxProjectBytes) throw new Error('项目文件超过 75 MB');
  await writeAtomic(path, text);
}
