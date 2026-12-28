import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { RecordingClip } from '../src/shared/model.js';
import { MAX_CHUNK_BYTES, MAX_RECORDING_MS, recordingChunkDecision } from '../src/shared/media.ts';

const isMissing = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'ENOENT';

export class RecordingStore {
  private root: string;
  private starting = false;
  private active = new Map<string, { file: FileHandle; bytes: number; pending: Promise<unknown> }>();
  constructor(root: string) { this.root = root; }
  private path(id: string, extension: string): string {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) throw new Error('无效的录制标识');
    return join(this.root, `${id}.${extension}`);
  }
  async begin(): Promise<string> {
    if (this.active.size || this.starting) throw new Error('已有录制正在进行');
    this.starting = true;
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const id = randomUUID();
      const file = await open(this.path(id, 'part'), 'wx', 0o600);
      this.active.set(id, { file, bytes: 0, pending: Promise.resolve() });
      return id;
    } finally { this.starting = false; }
  }
  async append(id: string, bytes: Uint8Array): Promise<{ limitReached: boolean }> {
    this.path(id, 'part');
    const session = this.active.get(id);
    if (!session) throw new Error('录制会话不存在');
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_CHUNK_BYTES) throw new Error('无效的录制分块或分块超过 16 MB');
    const result = session.pending.then(async () => {
      // MediaRecorder can split even the four-byte EBML signature across chunks.
      const header = [0x1a, 0x45, 0xdf, 0xa3];
      for (let i = 0; i < Math.min(bytes.length, 4 - session.bytes); i++) {
        if (bytes[i] !== header[session.bytes + i]) throw new Error('无效的 WebM 文件头');
      }
      const decision = recordingChunkDecision(session.bytes, bytes.length);
      if (!decision.accepted) return { limitReached: true };
      await session.file.writeFile(bytes);
      session.bytes += bytes.length;
      return { limitReached: decision.limitReached };
    });
    session.pending = result;
    return result;
  }
  async finish(id: string, durationMs: number): Promise<RecordingClip> {
    this.path(id, 'part');
    const session = this.active.get(id);
    if (!session) throw new Error('录制会话不存在');
    if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > MAX_RECORDING_MS + 10000) throw new Error('无效的录制时长');
    await session.pending;
    if (session.bytes < 4) throw new Error('未录制到完整的 WebM 文件头或视频数据');
    await session.file.sync(); await session.file.close(); this.active.delete(id);
    const clip: RecordingClip = { id, bytes: session.bytes, durationMs: Math.round(durationMs), createdAt: new Date().toISOString() };
    await rename(this.path(id, 'part'), this.path(id, 'webm'));
    await writeFile(this.path(id, 'json'), JSON.stringify(clip), { mode: 0o600 });
    return clip;
  }
  async discard(id: string): Promise<void> {
    await this.interrupt(id);
    await unlink(this.path(id, 'part'));
  }
  async interrupt(id: string): Promise<void> {
    this.path(id, 'part');
    const session = this.active.get(id);
    if (!session) throw new Error('录制会话不存在');
    await session.pending.then(() => undefined, () => undefined);
    await session.file.close(); this.active.delete(id);
  }
  async interruptedCount(): Promise<number> {
    let names: string[];
    try { names = await readdir(this.root); }
    catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return 0; throw error; }
    return names.filter(name => name.endsWith('.part') && !this.active.has(name.slice(0, -5))).length;
  }
  async list(): Promise<RecordingClip[]> {
    let names: string[];
    try { names = await readdir(this.root); }
    catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []; throw error; }
    const clips = await Promise.all(names.filter(name => name.endsWith('.json')).map(async name => {
      const id = name.slice(0, -5);
      let parsed: unknown;
      // Opening a plain clip in the studio adopts it into a project, which deletes this index and video while the
      // library is being listed, so an entry that is gone by the time it is read already left the flat library.
      try { parsed = JSON.parse(await readFile(this.path(id, 'json'), 'utf8')); }
      catch (error) { if (isMissing(error)) return undefined; throw error; }
      if (!parsed || typeof parsed !== 'object') throw new Error('录制索引损坏');
      const clip = parsed as RecordingClip;
      if (clip.id !== id || !Number.isFinite(clip.durationMs) || clip.durationMs <= 0 || !Number.isFinite(clip.bytes)
        || clip.bytes < 1 || !Number.isFinite(Date.parse(clip.createdAt))) throw new Error('录制索引格式无效');
      let bytes: number;
      try { bytes = (await stat(this.path(id, 'webm'))).size; }
      catch (error) { if (isMissing(error)) return undefined; throw error; }
      if (bytes !== clip.bytes) throw new Error('录制文件大小与索引不一致');
      return clip;
    }));
    return clips.filter((clip): clip is RecordingClip => clip !== undefined).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async videoPath(id: string): Promise<string> {
    const path = this.path(id, 'webm');
    if (!(await this.list()).some(clip => clip.id === id)) throw new Error('录制不存在或未完成');
    return path;
  }
  async remove(id: string): Promise<void> {
    await unlink(await this.videoPath(id)); await unlink(this.path(id, 'json'));
  }
}
