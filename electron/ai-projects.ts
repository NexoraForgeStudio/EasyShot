import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeAtomic } from './atomic-file.ts';
import type { EditorDocument, ProjectFile } from '../src/shared/model.ts';
import { maxProjectBytes, parseProject, projectVersion } from '../src/shared/project.ts';

export interface AiProjectSummary {
  id: string;
  name: string;
  revision: number;
  width: number;
  height: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoredAiProject extends AiProjectSummary {
  project: ProjectFile;
  path?: undefined;
}

interface StoredFile extends AiProjectSummary { project: ProjectFile }

const validId = (id: string) => {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) throw new Error('项目 ID 无效');
  return id.toLowerCase();
};

function summary(value: StoredFile): AiProjectSummary {
  const { id, name, revision, createdAt, updatedAt } = value;
  if (value.id !== id || value.name !== value.project.name || !Number.isSafeInteger(value.revision) || value.revision < 1 ||
      typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') throw new Error('项目元数据损坏');
  return { id, name, revision, width: value.project.document.width, height: value.project.document.height, createdAt, updatedAt };
}

export class AiProjectStore {
  private root: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(root: string) { this.root = root; }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work, work);
    this.queue = result.catch(() => {});
    return result;
  }

  private project(document: EditorDocument, name: string): ProjectFile {
    return parseProject({ format: 'easyshot', version: projectVersion(document), name, document });
  }

  private async read(id: string): Promise<StoredFile> {
    validId(id);
    const path = join(this.root, `${id}.json`);
    let value: unknown;
    try { value = JSON.parse(await readFile(path, 'utf8')); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('项目不存在');
      throw new Error('项目 JSON 损坏，无法读取');
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('项目格式损坏');
    const file = value as StoredFile;
    const project = parseProject(file.project);
    return { ...summary({ ...file, project }), project };
  }

  async create(name: string, document: EditorDocument): Promise<AiProjectSummary> {
    return this.serialize(async () => {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      if (typeof name !== 'string' || !name.trim() || name.length > 300) throw new Error('项目名称无效');
      const id = randomUUID(), now = new Date().toISOString();
      const value: StoredFile = { id, name, revision: 1, width: document.width, height: document.height,
        createdAt: now, updatedAt: now, project: this.project(document, name) };
      const text = JSON.stringify(value);
      if (Buffer.byteLength(text) > maxProjectBytes) throw new Error('项目文件超过 75 MB');
      await writeAtomic(join(this.root, `${id}.json`), text);
      return summary(value);
    });
  }

  async list(): Promise<AiProjectSummary[]> {
    return this.serialize(async () => {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const files = (await readdir(this.root)).filter(file => /^[a-f0-9-]{36}\.json$/i.test(file)).sort();
      const values = await Promise.all(files.map(file => this.read(file.slice(0, -5))));
      return values.map(summary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    });
  }

  async get(id: string): Promise<StoredAiProject> {
    return this.serialize(async () => {
      const { project, ...metadata } = await this.read(id);
      return { ...metadata, project };
    });
  }

  async update(id: string, expectedRevision: number, document: EditorDocument): Promise<AiProjectSummary> {
    return this.serialize(async () => {
      const previous = await this.read(id);
      if (previous.revision !== expectedRevision) throw new Error(`项目版本冲突：当前版本 ${previous.revision}`);
      const now = new Date().toISOString();
      const value: StoredFile = { ...summary(previous), name: previous.name, revision: previous.revision + 1,
        updatedAt: now, project: this.project(document, previous.name) };
      const text = JSON.stringify(value);
      if (Buffer.byteLength(text) > maxProjectBytes) throw new Error('项目文件超过 75 MB');
      await writeAtomic(join(this.root, `${id}.json`), text);
      return summary(value);
    });
  }

  async delete(id: string): Promise<boolean> {
    return this.serialize(async () => {
      validId(id);
      try { await rm(join(this.root, `${id}.json`)); return true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
    });
  }
}
