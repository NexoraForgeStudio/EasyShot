import { createHash, randomUUID } from 'node:crypto';
import type { Hash } from 'node:crypto';
import { copyFile, link, lstat, mkdir, open, readFile, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { RecordingAsset, RecordingClip, RecordingEdit, RecordingMusic, RecordingProject, RecordingProjectMedia, RecordingProjectSetup, RecordingVideoOverlayAsset } from '../src/shared/model.js';
import { MAX_CHUNK_BYTES, MAX_RECORDING_BYTES, MAX_RECORDING_MS, recordingChunkDecision } from '../src/shared/media.ts';
import { MAX_MUSIC_BYTES, parseRecordingMusic } from '../src/shared/recording-post.ts';
import { MAX_STUDIO_PROJECT_BYTES, parseRecordingAsset, parseRecordingEdit, parseRecordingEvents, parseRecordingProject, parseRecordingProjectSetup, recordingDuration, recordingId, recordingIdPattern, recordingProjectVersion } from '../src/shared/recording-project.ts';
import { writeAtomic } from './atomic-file.ts';
import { defaultRecordingTimeline, MAX_COMPOUND_MEMBERS } from '../src/shared/recording-timeline.ts';
import { MAX_RECORDING_VIDEO_OVERLAY_BYTES, parseRecordingVideoOverlayAsset } from '../src/shared/recording-video-overlays.ts';

interface AssetWriter { file: FileHandle; bytes: number; hash: Hash; digest?: string; closed: boolean }
interface Session { setup: RecordingProjectSetup; createdAt: string; assets: Map<RecordingAsset, AssetWriter>; bytes: number; failure?: Error }
function missing(error: unknown): boolean { return error instanceof Error && 'code' in error && error.code === 'ENOENT'; }
export class RecordingProjectStore {
  private active = new Map<string, Session>();
  private pending: Promise<unknown> = Promise.resolve();
  private root: string;
  constructor(root: string) { this.root = root; }
  private queue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }
  private path(id: string, suffix = '') { return join(this.root, `${recordingId(id)}${suffix}`); }
  private async directory(path: string) {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('录屏项目目录不是安全的本地目录');
  }
  private async ensureRoot() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await this.directory(this.root);
  }
  private async names(): Promise<string[]> {
    try { await this.directory(this.root); return await readdir(this.root); }
    catch (error) { if (missing(error)) return []; throw error; }
  }
  async has(id: string): Promise<boolean> {
    const path = this.path(id);
    try { await this.directory(this.root); await this.directory(path); return true; }
    catch (error) { if (missing(error)) return false; throw error; }
  }
  begin(value: unknown): Promise<string> {
    return this.queue(async () => {
      if (this.active.size) throw new Error('已有录屏项目正在进行');
      const setup = parseRecordingProjectSetup(value);
      await this.ensureRoot();
      const id = randomUUID(), path = this.path(id, '.part');
      await mkdir(path, { mode: 0o700 });
      const session: Session = { setup, createdAt: new Date().toISOString(), assets: new Map(), bytes: 0 };
      this.active.set(id, session);
      try {
        const roles: RecordingAsset[] = setup.effects.camera ? ['master', 'screen', 'camera'] : ['master', 'screen'];
        for (const role of roles) session.assets.set(role, { file: await open(join(path, `${role}.webm`), 'wx', 0o600), bytes: 0, hash: createHash('sha256'), closed: false });
        return id;
      } catch (error) {
        await this.close(session); this.active.delete(id);
        throw error;
      }
    });
  }
  append(id: string, role: unknown, bytes: Uint8Array): Promise<{ limitReached: boolean }> {
    return this.queue(async () => {
      this.path(id);
      const session = this.active.get(id), asset = session?.assets.get(parseRecordingAsset(role));
      if (!session || !asset || asset.closed) throw new Error('录屏素材轨道不存在或已经关闭');
      if (session.failure) throw session.failure;
      if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_CHUNK_BYTES) throw new Error('无效的录制分块或分块超过 16 MB');
      const header = [0x1a, 0x45, 0xdf, 0xa3];
      for (let i = 0; i < Math.min(bytes.length, 4 - asset.bytes); i++) if (bytes[i] !== header[asset.bytes + i]) throw new Error('无效的 WebM 文件头');
      const decision = recordingChunkDecision(session.bytes, bytes.length);
      if (!decision.accepted) return { limitReached: true };
      try { await asset.file.writeFile(bytes); }
      catch (error) { session.failure = error instanceof Error ? error : new Error(String(error)); throw error; }
      asset.hash.update(bytes); asset.bytes += bytes.length; session.bytes += bytes.length;
      return { limitReached: decision.limitReached };
    });
  }
  private async close(session: Session, sync = false) {
    for (const asset of session.assets.values()) {
      if (asset.closed) continue;
      if (sync) await asset.file.sync();
      await asset.file.close(); asset.closed = true;
    }
  }
  merge(ids: unknown): Promise<RecordingClip> {
    return this.queue(async () => {
      if (!Array.isArray(ids) || !ids.length || ids.length > MAX_COMPOUND_MEMBERS) throw new Error(`合并项目须按顺序选择 1–${MAX_COMPOUND_MEMBERS} 条录屏`);
      const sources: NonNullable<RecordingProject['sources']> = [], seen = new Set<string>();
      let video: RecordingProject['video'] | undefined;
      for (const value of ids) {
        const id = recordingId(value);
        if (seen.has(id)) throw new Error('同一条录屏不能在合并项目中重复出现');
        seen.add(id);
        let member: RecordingProject;
        try { member = await this.read(id, true); }
        catch (error) { if (missing(error)) throw new Error(`录屏 ${id} 不是可编辑项目或已不存在`); throw error; }
        if (member.sources) throw new Error(`录屏 ${id} 本身就是合并项目，不能再次合并`);
        const asset = member.assets?.master ?? member.media;
        if (!asset) throw new Error(`录屏 ${id} 缺少合成成片素材`);
        sources.push({ id, role: 'master', durationMs: member.durationMs, bytes: asset.bytes, sha256: asset.sha256 });
        video ??= { width: member.video.width, height: member.video.height, fps: member.video.fps };
      }
      const durationMs = sources.reduce((sum, source) => sum + source.durationMs, 0);
      if (durationMs > MAX_RECORDING_MS) throw new Error(`合并后总时长 ${Math.ceil(durationMs / 60000)} 分钟，超过 30 分钟上限`);
      if (!video) throw new Error('合并项目至少需要一条录屏');
      const id = randomUUID(), path = this.path(id, '.part');
      // The first member's canvas is fixed here; later members are normalized into it at render time.
      const project = parseRecordingProject({
        format: 'easyshot-recording', version: 17, id, revision: 0, createdAt: new Date().toISOString(), durationMs, video, sources, events: [],
        edit: { trim: { start: 0, end: durationMs }, effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } },
      });
      await mkdir(path, { mode: 0o700 });
      try {
        await writeAtomic(join(path, 'project.json'), Buffer.from(JSON.stringify(project)));
        if (await this.has(id)) throw new Error('录屏项目标识已存在，未覆盖原项目');
        await rename(path, this.path(id));
      } catch (error) {
        await this.deleteAssets(path).catch(() => undefined);
        throw error;
      }
      return this.clip(project);
    });
  }
  adopt(value: { id: string; sourcePath: string; bytes: number; sha256: string; durationMs: number; createdAt: string; video: RecordingProject['video'] }): Promise<RecordingClip> {
    return this.queue(async () => {
      const id = recordingId(value.id), path = this.path(id, '.part'), source = value.sourcePath;
      if (await this.has(id)) throw new Error('该录屏已经是可编辑项目');
      const info = await lstat(source);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== value.bytes || value.bytes < 4) throw new Error('旧录屏文件与索引不一致');
      const handle = await open(source, 'r');
      try {
        const header = Buffer.alloc(4);
        await handle.read(header, 0, 4, 0);
        if (!header.equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) throw new Error('旧录屏不是有效的 WebM 文件');
      } finally { await handle.close(); }
      const durationMs = recordingDuration(value.durationMs), asset = { bytes: value.bytes, sha256: value.sha256 };
      const edit: RecordingEdit = { trim: { start: 0, end: durationMs }, effects: { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } };
      const project = parseRecordingProject({
        format: 'easyshot-recording', version: recordingProjectVersion(edit), id, revision: 0, createdAt: value.createdAt, durationMs,
        video: value.video, assets: { master: asset, screen: asset }, events: [], edit,
      });
      await this.ensureRoot();
      await mkdir(path, { mode: 0o700 });
      try {
        for (const role of ['master', 'screen'] as const) {
          try { await link(source, join(path, `${role}.webm`)); }
          catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'EXDEV')) throw error;await copyFile(source, join(path, `${role}.webm`)); }
        }
        await writeAtomic(join(path, 'project.json'), Buffer.from(JSON.stringify(project)));
        if (await this.has(id)) throw new Error('录屏项目标识已存在，未覆盖原项目');
        await rename(path, this.path(id));
      } catch (error) {
        for (const name of ['master.webm', 'screen.webm', 'project.json']) await unlink(join(path, name)).catch(() => undefined);
        await rmdir(path).catch(() => undefined);
        throw error;
      }
      return this.clip(project);
    });
  }
  importMedia(value: {
    sourcePath: string; name: string; durationMs: number;
    width: number; height: number; fps: 15 | 30 | 60; hasAudio: boolean;
  }): Promise<RecordingClip> {
    return this.queue(async () => {
      const source = value.sourcePath, info = await lstat(source);
      if (!info.isFile() || info.isSymbolicLink() || info.size < 4 || info.size > MAX_RECORDING_BYTES) throw new Error('导入视频必须为 4 字节至 1 GB 的普通本地文件');
      await this.ensureRoot();
      const id = randomUUID(), path = this.path(id, '.part'), staged = join(path, 'source.media');
      await mkdir(path, { mode: 0o700 });
      try {
        await copyFile(source, staged);
        const handle = await open(staged, 'r+');
        let sha256: string;
        try {
          await handle.chmod(0o600);
          const hash = createHash('sha256');
          for await (const bytes of handle.createReadStream({ start: 0, end: info.size - 1, autoClose: false })) hash.update(bytes);
          sha256 = hash.digest('hex');
          if ((await handle.stat()).size !== info.size) throw new Error('导入视频复制后大小不一致');
        } finally { await handle.close(); }
        const fileName = `source-${sha256}.media`;
        await rename(staged, join(path, fileName));
        const media: RecordingProjectMedia = {
          fileName, name: value.name, bytes: info.size, sha256,
          width: value.width, height: value.height, fps: value.fps, hasAudio: value.hasAudio,
        };
        const durationMs = recordingDuration(value.durationMs,true);
        const effects = { camera: false, cameraCorner: 'right', clicks: false, shortcuts: false, zoom: false } as const;
        const project = parseRecordingProject({
          format: 'easyshot-recording', version: 31, id, revision: 0, createdAt: new Date().toISOString(), durationMs,
          video: { width: value.width, height: value.height, fps: value.fps }, media, events: [],
          edit: {
            trim: { start: 0, end: durationMs }, effects,
            timeline: {
              source: 'master', segments: [{ start: 0, end: durationMs }],
              camera: { visible: false, x: 0, y: 0, width: .2, height: .2 },
              cursor: { visible: false, clicks: false, size: 20, color: '#ffd54a' },
              track: { locked: false, hidden: false, muted: false },
            },
          },
        });
        await writeAtomic(join(path, 'project.json'), Buffer.from(JSON.stringify(project)));
        if (await this.has(id)) throw new Error('录屏项目标识已存在，未覆盖原项目');
        await rename(path, this.path(id));
        return this.clip(project);
      } catch (error) {
        for (const name of ['source.media', 'project.json']) await unlink(join(path, name)).catch(() => undefined);
        await rmdir(path).catch(() => undefined);
        throw error;
      }
    });
  }
  finish(id: string, duration: number, events: unknown): Promise<RecordingClip> {
    return this.queue(async () => {
      const path = this.path(id, '.part'), session = this.active.get(id);
      if (!session) throw new Error('录屏项目会话不存在');
      if (session.failure) throw session.failure;
      const durationMs = recordingDuration(Math.round(duration)), parsedEvents = parseRecordingEvents(events, durationMs);
      const assets = new Map<RecordingAsset, { bytes: number; sha256: string }>();
      for (const [role, asset] of session.assets) {
        if (asset.bytes < 4) throw new Error('录屏素材没有完整的 WebM 文件头');
        asset.digest ??= asset.hash.digest('hex');
        assets.set(role, { bytes: asset.bytes, sha256: asset.digest });
      }
      const project = parseRecordingProject({
        format: 'easyshot-recording', version: recordingProjectVersion({ trim: { start: 0, end: durationMs }, effects: session.setup.effects }, session.setup.cursorCapture, session.setup.quality), id, revision: 0, createdAt: session.createdAt, durationMs,
        ...(session.setup.cursorCapture ? { cursorCapture: session.setup.cursorCapture } : {}),
        video: { width: session.setup.width, height: session.setup.height, fps: session.setup.fps, ...(session.setup.quality === undefined ? {} : { quality: session.setup.quality }) },
        assets: Object.fromEntries(assets), events: parsedEvents, edit: { trim: { start: 0, end: durationMs }, effects: session.setup.effects },
      });
      await this.close(session, true);
      await this.directory(this.root); await this.directory(path);
      await writeAtomic(join(path, 'project.json'), Buffer.from(JSON.stringify(project)));
      if (await this.has(id)) throw new Error('录屏项目标识已存在，未覆盖原项目');
      await rename(path, this.path(id)); this.active.delete(id);
      return this.clip(project);
    });
  }
  interrupt(id: string): Promise<void> {
    return this.queue(async () => {
      this.path(id);
      const session = this.active.get(id);
      if (!session) throw new Error('录屏项目会话不存在');
      await this.close(session); this.active.delete(id);
    });
  }
  async discard(id: string): Promise<void> {
    await this.interrupt(id);
    await this.queue(async () => { await this.deleteAssets(this.path(id, '.part')); });
  }
  interruptedCount(): Promise<number> {
    return this.queue(async () => (await this.names()).filter(name => name.endsWith('.part') && recordingIdPattern.test(name.slice(0, -5)) && !this.active.has(name.slice(0, -5))).length);
  }
  pendingDeletions(): Promise<number> {
    return this.queue(async () => (await this.names()).filter(name => name.endsWith('.deleting') && recordingIdPattern.test(name.slice(0, -9))).length);
  }
  async cleanupDeletions(): Promise<void> {
    const ids = await this.queue(async () => (await this.names()).filter(name => name.endsWith('.deleting') && recordingIdPattern.test(name.slice(0, -9))).map(name => name.slice(0, -9)));
    for (const id of ids) await this.queue(() => this.deleteAssets(this.path(id, '.deleting')));
  }
  private async managedFiles(path: string): Promise<string[]> {
    await this.directory(path);
    const names = await readdir(path), allowed = ['master.webm', 'screen.webm', 'camera.webm', 'project.json'];
    for (const name of names) {
      if (!allowed.includes(name) && !/^music-[a-f0-9]{64}\.audio$/.test(name) && !/^overlay-[a-f0-9]{64}\.video$/.test(name)
        && !/^source-[a-f0-9]{64}\.media$/.test(name)) throw new Error('项目目录含未跟踪文件，未执行删除');
      const info = await lstat(join(path, name));
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('录屏素材不是可删除的普通文件');
    }
    return names;
  }
  private async deleteAssets(path: string) {
    const names = await this.managedFiles(path);
    for (const name of names) await unlink(join(path, name));
    await rmdir(path);
  }
  private async clip(project: RecordingProject): Promise<RecordingClip> {
    const path = this.path(project.id);
    const managedBytes = await Promise.all((await readdir(path)).filter(name => /^music-[a-f0-9]{64}\.audio$/.test(name) || /^overlay-[a-f0-9]{64}\.video$/.test(name) || /^source-[a-f0-9]{64}\.media$/.test(name)).map(async name => {
      const info = await lstat(join(path, name));
      const label = name.startsWith('music-') ? '配乐' : name.startsWith('source-') ? '导入视频' : '视频叠加';
      if (!info.isFile() || info.isSymbolicLink()) throw new Error(`${label}素材不是普通文件，未统计外部文件`);
      return info.size;
    }));
    const assets = project.assets === undefined ? undefined : Object.values(project.assets);
    return { id: project.id, bytes: project.assets?.master.bytes ?? project.media?.bytes ?? 0, totalBytes: (assets?.reduce((sum, a) => sum + a.bytes, 0) ?? 0) + managedBytes.reduce((sum, bytes) => sum + bytes, 0), durationMs: project.durationMs, createdAt: project.createdAt, editable: true,
      ...(project.sources ? { compound: true, members: project.sources.length } : {}), ...(project.media ? { name: project.media.name, imported: true } : {}) };
  }
  private ownAssets(project: RecordingProject): NonNullable<RecordingProject['assets']> {
    if (project.sources) throw new Error('复合录屏项目没有自有素材文件');
    if (project.media) throw new Error('导入视频项目没有录屏素材轨道');
    if (!project.assets) throw new Error('项目没有录屏素材轨道');
    return project.assets;
  }
  private async verifySources(project: RecordingProject): Promise<void> {
    for (const source of project.sources ?? []) {
      let member: RecordingProject;
      try { member = await this.read(source.id, false); }
      catch (error) { if (missing(error)) throw new Error(`合并成员 ${source.id} 已不存在或缺少项目元数据`); throw error; }
      if (member.sources) throw new Error(`合并成员 ${source.id} 是复合项目，不能再次合并`);
      const asset = member.assets?.[source.role] ?? (source.role==='master'?member.media:undefined);
      if (!asset) throw new Error(`合并成员 ${source.id} 缺少${source.role === 'master' ? '合成成片' : '增强前屏幕'}素材`);
      if (asset.bytes !== source.bytes || asset.sha256 !== source.sha256) throw new Error(`合并成员 ${source.id} 的素材校验值已变化`);
      if (member.durationMs !== source.durationMs) throw new Error(`合并成员 ${source.id} 的时长与固定值不一致`);
      const handle = await open(join(this.path(source.id), member.media?.fileName ?? `${source.role}.webm`), 'r');
      try {
        const hash = createHash('sha256');
        for await (const bytes of handle.createReadStream({ start: 0, end: source.bytes - 1, autoClose: false })) hash.update(bytes);
        if (hash.digest('hex') !== source.sha256 || (await handle.stat()).size !== source.bytes) throw new Error(`合并成员 ${source.id} 的素材内容与固定校验值不一致`);
      } finally { await handle.close(); }
    }
  }
  private async read(id: string, verifyHash: boolean): Promise<RecordingProject> {
    const path = this.path(id);
    await this.directory(this.root); await this.directory(path);
    const manifest = join(path, 'project.json'), info = await lstat(manifest);
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_STUDIO_PROJECT_BYTES) throw new Error('录屏项目元数据文件无效或超过 14 MB');
    let value: unknown;
    try { value = JSON.parse(await readFile(manifest, 'utf8')); }
    catch (error) { if (error instanceof SyntaxError) throw new Error('录屏项目元数据损坏'); throw error; }
    const project = parseRecordingProject(value);
    if (project.id !== id) throw new Error('录屏项目标识与目录不一致');
    if (project.sources) { if (verifyHash) await this.verifySources(project); }
    else if (project.media) {
      const file = join(path, project.media.fileName), info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== project.media.bytes) throw new Error('导入视频文件或大小校验失败');
      if (verifyHash) {
        const handle = await open(file, 'r');
        try {
          const hash = createHash('sha256');
          for await (const bytes of handle.createReadStream({ start: 0, end: project.media.bytes - 1, autoClose: false })) hash.update(bytes);
          if (hash.digest('hex') !== project.media.sha256) throw new Error('导入视频内容校验失败，原文件未改动');
        } finally { await handle.close(); }
      }
    } else for (const [role, asset] of Object.entries(this.ownAssets(project))) {
      const file = join(path, `${role}.webm`), info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size !== asset.bytes) throw new Error('录屏素材文件或大小校验失败');
      const handle = await open(file, 'r');
      try {
        const header = Buffer.alloc(4);
        await handle.read(header, 0, 4, 0);
        if (!header.equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) throw new Error('录屏素材不是有效的 WebM 文件');
        if (verifyHash) {
          const hash = createHash('sha256');
          for await (const bytes of handle.createReadStream({ start: 0, end: asset.bytes - 1, autoClose: false })) hash.update(bytes);
          if (hash.digest('hex') !== asset.sha256 || (await handle.stat()).size !== asset.bytes) throw new Error('录屏素材内容校验失败，原文件未改动');
        }
      } finally { await handle.close(); }
    }
    if (project.edit.timeline?.audio?.music) await this.readMusic(id, project.edit.timeline.audio.music.asset, verifyHash, '配乐');
    if (project.edit.timeline?.audio?.voiceover) await this.readMusic(id, project.edit.timeline.audio.voiceover.asset, verifyHash, '旁白');
    for (const overlay of project.edit.timeline?.videoOverlays ?? []) await this.readVideoOverlay(id, overlay.asset, verifyHash);
    return project;
  }
  list(): Promise<RecordingClip[]> {
    return this.queue(async () => {
      const projects = await Promise.all((await this.names()).filter(name => recordingIdPattern.test(name)).map(id => this.read(id, false)));
      return (await Promise.all(projects.map(project => this.clip(project)))).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    });
  }
  load(id: string): Promise<RecordingProject> { return this.queue(() => this.read(id, true)); }
  assetPath(id: string, value: unknown): Promise<string> {
    return this.queue(async () => {
      const role = parseRecordingAsset(value), project = await this.read(id, false);
      if (project.media) {
        if (role !== 'master') throw new Error('导入视频项目只有主轨素材');
        return join(this.path(id), project.media.fileName);
      }
      const assets = this.ownAssets(project);
      if (!assets[role]) throw new Error('此录屏没有该素材轨道');
      return join(this.path(id), `${role}.webm`);
    });
  }
  private async readMusic(id: string, value: unknown, verifyHash: boolean, label = '音频'): Promise<string> {
    const asset = parseRecordingMusic(value), path = this.path(id);await this.directory(this.root);await this.directory(path);
    const file = join(path, `music-${asset.sha256}.audio`), info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== asset.bytes) throw new Error(`${label}文件或大小校验失败`);
    if (verifyHash && createHash('sha256').update(await readFile(file)).digest('hex') !== asset.sha256) throw new Error(`${label}内容校验失败，原文件未改动`);
    return file;
  }
  musicPath(id: string, asset: RecordingMusic): Promise<string> { return this.queue(() => this.readMusic(id, asset, true)); }
  audioPath(id: string, sha256: unknown): Promise<string> {
    return this.queue(async () => {
      if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('音频素材标识无效');
      await this.read(id, false);
      const file = join(this.path(id), `music-${sha256}.audio`), info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('音频素材不是普通文件');
      return file;
    });
  }
  private async readVideoOverlay(id: string, value: unknown, verifyHash: boolean): Promise<string> {
    const asset = parseRecordingVideoOverlayAsset(value), path = this.path(id);
    await this.directory(this.root);await this.directory(path);
    const file = join(path, asset.fileName), info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== asset.bytes) throw new Error('视频叠加文件或大小校验失败');
    if (verifyHash && createHash('sha256').update(await readFile(file)).digest('hex') !== asset.sha256) throw new Error('视频叠加内容校验失败，原文件未改动');
    return file;
  }
  videoOverlayPath(id: string, fileName: unknown): Promise<string> {
    return this.queue(async () => {
      const project = await this.read(id, false), overlay = project.edit.timeline?.videoOverlays?.find(value => value.asset.fileName === fileName);
      if (overlay) return this.readVideoOverlay(id, overlay.asset, true);
      if (typeof fileName !== 'string' || !/^overlay-[a-f0-9]{64}\.video$/.test(fileName)) throw new Error('视频叠加素材不存在');
      const path = this.path(id);
      await this.directory(this.root);await this.directory(path);
      const file = join(path, fileName), info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('待加入的视频素材不是普通文件');
      const sha256 = createHash('sha256').update(await readFile(file)).digest('hex');
      if (fileName !== `overlay-${sha256}.video`) throw new Error('待加入的视频素材校验失败');
      return file;
    });
  }
  importVideoOverlay(id: string, bytes: Uint8Array, name: string, metadata: { durationMs: number; width: number; height: number }): Promise<RecordingVideoOverlayAsset> {
    return this.queue(async () => {
      await this.read(id, true);
      if (!(bytes instanceof Uint8Array) || bytes.length < 4 || bytes.length > MAX_RECORDING_VIDEO_OVERLAY_BYTES) throw new Error('视频叠加须为 4 字节至 100 MB');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const asset = parseRecordingVideoOverlayAsset({ fileName: `overlay-${sha256}.video`, bytes: bytes.length, sha256, ...metadata, name });
      const file = join(this.path(id), asset.fileName);
      try { await lstat(file); }
      catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
        await writeAtomic(file, Buffer.from(bytes));
      }
      return asset;
    });
  }
  importMusic(id: string, bytes: Uint8Array, name: string, probe: (path: string) => Promise<number>): Promise<RecordingMusic> {
    return this.queue(async () => {
      await this.read(id, true);
      if (!(bytes instanceof Uint8Array) || bytes.length < 4 || bytes.length > MAX_MUSIC_BYTES) throw new Error('配乐必须为 4 字节至 100 MB');
      const sha256 = createHash('sha256').update(bytes).digest('hex'), path = this.path(id), file = join(path, `music-${sha256}.audio`);
      const names = await this.managedFiles(path), exists = names.includes(`music-${sha256}.audio`);
      const sizes = await Promise.all(names.filter(n => n !== 'project.json').map(async n => (await lstat(join(path, n))).size));
      if (!exists && (names.filter(n => n.startsWith('music-')).length >= 16 || sizes.reduce((a, b) => a + b, 0) + bytes.length > MAX_RECORDING_BYTES)) throw new Error('项目音频最多 16 份，所有本地素材共用 1 GB 上限');
      if (!exists) await writeAtomic(file, Buffer.from(bytes));
      try {
        const durationMs = await probe(file), asset = parseRecordingMusic({ bytes: bytes.length, sha256, durationMs, name });
        await this.readMusic(id, asset, true);return asset;
      } catch (error) { if (!exists) await unlink(file);throw error; }
    });
  }
  save(id: string, value: unknown, revision: number, validate?: (edit: RecordingEdit) => void): Promise<RecordingProject> {
    return this.queue(async () => {
      const project = await this.read(id, true);
      if (!Number.isSafeInteger(revision) || project.revision !== revision) throw new Error('录屏编辑版本已变化，请重新打开项目');
      const edit = parseRecordingEdit(value, project.durationMs, !!project.assets?.camera, project.events, project.cursorCapture);
      const previousTimeline = defaultRecordingTimeline(project);
      if (project.edit.timeline && !edit.timeline) throw new Error('新版录屏项目必须保留时间线信息，请重新打开');
      if (project.edit.timeline?.composition && !edit.timeline?.composition) throw new Error('新版录屏项目必须保留构图和缩放信息，请重新打开');
      if (project.edit.timeline?.crop && !edit.timeline?.crop) throw new Error('新版录屏项目须保留裁剪设置，恢复全幅请设置完整原片范围');
      if (project.edit.timeline?.audio && !edit.timeline?.audio) throw new Error('新版录屏项目须保留音频设置，重置请使用默认音量且移除配乐');
      if (project.edit.timeline?.cursor.shape !== undefined && edit.timeline?.cursor.shape === undefined) throw new Error('新版录屏项目须保留光标外观设置，恢复默认请显式选择箭头');
      if (project.edit.timeline?.motionBlur !== undefined && edit.timeline?.motionBlur === undefined) throw new Error('新版录屏项目须保留运动模糊设置，关闭请将强度设为 0');
      if (project.edit.effects.clickAppearance !== undefined && edit.effects.clickAppearance === undefined) throw new Error('新版录屏项目须保留录制点击外观设置');
      if (project.edit.timeline?.clickAppearance !== undefined && edit.timeline?.clickAppearance === undefined) throw new Error('新版录屏项目须保留时间线点击外观设置，关闭请取消显示点击提示');
      if (edit.timeline?.audio?.music) await this.readMusic(id, edit.timeline.audio.music.asset, true);
      if (edit.timeline?.audio?.voiceover) await this.readMusic(id, edit.timeline.audio.voiceover.asset, true);
      if (project.edit.effects.shortcutAppearance !== undefined && edit.effects.shortcutAppearance === undefined) throw new Error('新版录屏项目须保留录制快捷键外观');
      if (project.edit.effects.cameraShape !== undefined && edit.effects.cameraShape === undefined) throw new Error('新版录屏项目须保留录制摄像头形状');
      if (edit.timeline && previousTimeline.shortcutAppearance !== undefined && edit.timeline.shortcutAppearance === undefined) throw new Error('新版录屏项目须保留快捷键外观');
      if (edit.timeline && previousTimeline.shortcuts !== undefined && edit.timeline.shortcuts === undefined) throw new Error('新版录屏项目须保留快捷键图层开关');
      if (edit.timeline && previousTimeline.camera.shape !== undefined && edit.timeline.camera.shape === undefined) throw new Error('新版录屏项目须保留摄像头形状');
      if (edit.timeline && previousTimeline.quality !== undefined && edit.timeline.quality === undefined) throw new Error('新版录屏项目须保留导出质量');
      const updated = parseRecordingProject({ ...project, version: recordingProjectVersion(edit, project.cursorCapture, project.video.quality, !!project.sources, !!project.media), revision: project.revision + 1, edit });
      validate?.(updated.edit);
      const manifest = Buffer.from(JSON.stringify(updated));
      if (manifest.length > MAX_STUDIO_PROJECT_BYTES) throw new Error('录屏项目元数据超过 14 MB，请减少图片元素或缩小图片');
      await writeAtomic(join(this.path(id), 'project.json'), manifest);
      return updated;
    });
  }
  remove(id: string): Promise<void> {
    return this.queue(async () => {
      const path = this.path(id);
      await this.read(id, false);
      await this.managedFiles(path);
      const deleting = this.path(id, '.deleting');
      await rename(path, deleting);
      await this.deleteAssets(deleting);
    });
  }
}
