import { randomUUID } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface Artifact {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  createdAt: string;
}

interface StoredArtifact extends Artifact {
  file: string;
}

const EXTENSIONS: Record<string, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/wav': '.wav',
  'application/json': '.json', 'text/plain': '.txt', 'text/html': '.html',
};
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function safeName(name: string): string {
  if (!name || /^[a-zA-Z]:[\\/]/.test(name) || name.startsWith('/') || name.startsWith('\\') || name.includes('\0')) throw new Error('Artifact name must be a relative file name');
  const base = name.split(/[\\/]/).pop()!;
  if (!base || base === '.' || base === '..' || Buffer.byteLength(base) > 200) throw new Error('Invalid artifact name');
  return base;
}

export class ArtifactStore {
  private readonly root: string;
  private readonly maxArtifacts: number;

  constructor(root: string, maxArtifacts = 100) {
    this.root = root;
    this.maxArtifacts = Math.max(1, Math.floor(maxArtifacts));
  }

  async put(name: string, data: Buffer | Uint8Array, mimeType: string): Promise<Artifact> {
    const id = randomUUID();
    const extension = EXTENSIONS[mimeType] ?? '';
    const file = `${id}${extension}`;
    const stored: StoredArtifact = { id, name: safeName(name), mimeType, size: data.byteLength, createdAt: new Date().toISOString(), file };
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await writeFile(join(this.root, file), data);
    await writeFile(join(this.root, `${id}.json`), JSON.stringify(stored));
    await this.cleanup();
    await this.enforceRetention();
    return this.publicArtifact(stored);
  }

  async get(id: string): Promise<Artifact | undefined> {
    const stored = await this.stored(id);
    return stored ? this.publicArtifact(stored) : undefined;
  }

  async list(): Promise<Artifact[]> {
    const entries = await readdir(this.root, { withFileTypes: true });
    const artifacts: Artifact[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const id = entry.name.slice(0, -5);
      const artifact = await this.get(id);
      if (artifact) artifacts.push(artifact);
    }
    return artifacts.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async read(id: string): Promise<{ artifact: Artifact; data: Buffer } | undefined> {
    const stored = await this.stored(id);
    if (!stored) return undefined;
    try { return { artifact: this.publicArtifact(stored), data: await readFile(join(this.root, stored.file)) }; }
    catch { return undefined; }
  }

  async open(id: string): Promise<{ artifact: Artifact; stream: ReadStream } | undefined> {
    const stored = await this.stored(id);
    if (!stored) return undefined;
    const path = join(this.root, stored.file);
    try { await stat(path); }
    catch { return undefined; }
    return { artifact: this.publicArtifact(stored), stream: createReadStream(path) };
  }

  async delete(id: string): Promise<boolean> {
    const stored = await this.stored(id);
    if (!stored) return false;
    await Promise.all([
      unlink(join(this.root, stored.file)).catch(() => {}),
      unlink(join(this.root, `${id}.json`)).catch(() => {}),
    ]);
    return true;
  }

  async cleanup(): Promise<void> {
    const entries = await readdir(this.root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const id = entry.name.slice(0, -5);
      const stored = await this.stored(id);
      if (stored) {
        try { await stat(join(this.root, stored.file)); }
        catch { await unlink(join(this.root, `${id}.json`)).catch(() => {}); }
      } else {
        await unlink(join(this.root, `${id}.json`)).catch(() => {});
      }
    }
  }

  private async stored(id: string): Promise<StoredArtifact | undefined> {
    if (!ID.test(id)) return undefined;
    try {
      const value = JSON.parse(await readFile(join(this.root, `${id}.json`), 'utf8')) as StoredArtifact;
      if (value.id !== id || value.file !== `${id}${EXTENSIONS[value.mimeType] ?? ''}`) return undefined;
      return value;
    } catch { return undefined; }
  }

  private async enforceRetention(): Promise<void> {
    const artifacts = await this.list();
    for (const artifact of artifacts.slice(Math.max(0, this.maxArtifacts))) await this.delete(artifact.id);
  }

  private publicArtifact(stored: StoredArtifact): Artifact {
    return { id: stored.id, name: stored.name, mimeType: stored.mimeType, size: stored.size, createdAt: stored.createdAt };
  }
}
