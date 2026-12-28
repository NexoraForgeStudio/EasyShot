import { z } from 'zod/v4';
import type { CaptureMeta, CaptureSource, OcrLanguage, OcrProgress, OcrResult } from '../src/shared/model.ts';
import { parseImageExport } from '../src/shared/image-export.ts';
import { parseOcrLanguages } from '../src/shared/recognition.ts';
import type { ArtifactStore } from './ai-artifacts.ts';
import type { McpToolDefinition } from './mcp.ts';

export interface CapturedImage extends CaptureMeta { png: Buffer }
export interface OpenedCapture extends CaptureMeta { png: Buffer }

export interface MediaToolDependencies {
  listSources: () => Promise<CaptureSource[]>;
  capture: (input: { target: 'source' | 'fullscreen' | 'active-window'; sourceId?: string; delaySeconds: number }) => Promise<CapturedImage>;
  listHistory: () => Promise<CaptureMeta[]>;
  openCapture: (id: string) => Promise<OpenedCapture>;
  inspectImage: (bytes: Buffer) => { width: number; height: number };
  exportImage: (bytes: Buffer, options: ReturnType<typeof parseImageExport>) => Promise<Buffer>;
  recognize: (bytes: Buffer, languages: OcrLanguage[] | undefined, layout: boolean, progress: (value: OcrProgress) => void) => Promise<OcrResult>;
  cancelOcr: () => void;
  copyImage: (bytes: Buffer) => Promise<void>;
  deleteCapture: (id: string) => Promise<void>;
  captureWeb: (url: string, signal: AbortSignal) => Promise<Buffer>;
}

const id = z.string().uuid();
const optionalId = id.optional();
const confirm = z.literal(true);
const jobKey = z.string().min(1).max(120).optional();

function requireConfirmation(value: unknown): void {
  if (value !== true) throw new Error('This operation requires explicit confirmation; pass confirm: true');
}

async function loadImage(args: { captureId?: string; artifactId?: string }, dependencies: MediaToolDependencies, artifacts: ArtifactStore): Promise<{ bytes: Buffer; name: string }> {
  if (Boolean(args.captureId) === Boolean(args.artifactId)) throw new Error('Provide exactly one of captureId or artifactId');
  if (args.captureId) {
    const capture = await dependencies.openCapture(args.captureId);
    return { bytes: capture.png, name: `${capture.name}.png` };
  }
  const stored = await artifacts.read(args.artifactId!);
  if (!stored) throw new Error('Artifact not found');
  if (!stored.artifact.mimeType.startsWith('image/')) throw new Error('Artifact is not an image');
  return { bytes: stored.data, name: stored.artifact.name };
}

export function createMediaTools(dependencies: MediaToolDependencies, artifacts: ArtifactStore): McpToolDefinition[] {
  return [
    {
      name: 'easyshot.capture.sources', description: 'List available screen and window capture sources.', inputSchema: {}, risk: 'low',
      handler: async () => ({ sources: await dependencies.listSources() }),
    },
    {
      name: 'easyshot.capture', description: 'Capture a screen, window, fullscreen, or active window and retain it in EasyShot history.', inputSchema: {
        target: z.enum(['source', 'fullscreen', 'active-window']).default('source'),
        sourceId: z.string().min(1).max(300).optional(), delaySeconds: z.union([z.literal(0), z.literal(3), z.literal(5), z.literal(10)]).default(0), confirm,
        idempotencyKey: jobKey,
      }, risk: 'medium', execution: 'job',
      handler: async (args, context) => {
        requireConfirmation(args.confirm);
        if (args.target === 'source' && !args.sourceId) throw new Error('sourceId is required when target is source');
        const capture = await dependencies.capture({ target: args.target, sourceId: args.sourceId, delaySeconds: args.delaySeconds });
        context.progress(0.8, 'Storing capture');
        const artifact = await artifacts.put(`${capture.name}.png`, capture.png, 'image/png');
        return { capture: { id: capture.id, name: capture.name, width: capture.width, height: capture.height, createdAt: capture.createdAt }, artifact };
      },
    },
    {
      name: 'easyshot.capture.web', description: 'Capture a full public HTTP or HTTPS web page as a managed PNG.', inputSchema: {
        url: z.string().min(1).max(4096), confirm, idempotencyKey: jobKey,
      }, risk: 'medium', execution: 'job', handler: async (args, context) => {
        requireConfirmation(args.confirm);
        context.progress(0.1, 'Loading public web page');
        const png = await dependencies.captureWeb(args.url, context.signal);
        if (png.length > 50 * 1024 * 1024) throw new Error('网页图片超过 50 MB');
        return { artifact: await artifacts.put('web-capture.png', png, 'image/png') };
      },
    },
    {
      name: 'easyshot.history.list', description: 'List EasyShot screenshot history metadata.', inputSchema: { limit: z.number().int().min(1).max(500).default(100) }, risk: 'low',
      handler: async ({ limit }) => ({ items: (await dependencies.listHistory()).slice(0, limit) }),
    },
    {
      name: 'easyshot.image.export', description: 'Export a history capture or managed image artifact as PNG or JPEG.', inputSchema: {
        captureId: optionalId, artifactId: optionalId, format: z.enum(['png', 'jpeg']).default('png'),
        width: z.number().int().min(1).max(8192).optional(), height: z.number().int().min(1).max(8192).optional(),
        quality: z.number().int().min(1).max(100).default(92), name: z.string().min(1).max(120).optional(), idempotencyKey: jobKey,
      }, risk: 'low', execution: 'job',
      handler: async (args, context) => {
        const source = await loadImage(args, dependencies, artifacts);
        const natural = dependencies.inspectImage(source.bytes);
        const options = parseImageExport({ format: args.format, width: args.width, height: args.height, quality: args.quality }, natural);
        context.progress(0.5, 'Rendering image');
        const bytes = await dependencies.exportImage(source.bytes, options);
        const artifact = await artifacts.put(args.name ?? `export.${options.format === 'jpeg' ? 'jpg' : 'png'}`, bytes, options.format === 'jpeg' ? 'image/jpeg' : 'image/png');
        return { artifact, width: options.width, height: options.height, format: options.format };
      },
    },
    {
      name: 'easyshot.ocr', description: 'Recognize text in a history capture or managed image artifact.', inputSchema: {
        captureId: optionalId, artifactId: optionalId,
        languages: z.array(z.enum(['eng', 'chi_sim', 'jpn', 'kor', 'chi_tra', 'fra', 'deu', 'spa', 'por', 'ita', 'rus', 'ukr', 'ara', 'tha', 'vie'])).min(1).max(5).optional(),
        layout: z.boolean().default(false), idempotencyKey: jobKey,
      }, risk: 'medium', execution: 'job',
      handler: async (args, context) => {
        const source = await loadImage(args, dependencies, artifacts);
        const languages = args.languages === undefined ? undefined : parseOcrLanguages(args.languages);
        const cancel = () => dependencies.cancelOcr();
        if (context.signal.aborted) { cancel(); throw new Error('OCR cancelled'); }
        context.signal.addEventListener('abort', cancel, { once: true });
        try {
          return await dependencies.recognize(source.bytes, languages, args.layout, value => context.progress(value.progress, value.status));
        } finally { context.signal.removeEventListener('abort', cancel); }
      },
    },
    {
      name: 'easyshot.image.copy', description: 'Copy a history capture or managed image to the system clipboard.', inputSchema: { captureId: optionalId, artifactId: optionalId, confirm }, risk: 'medium', execution: 'job',
      handler: async args => { requireConfirmation(args.confirm); await dependencies.copyImage((await loadImage(args, dependencies, artifacts)).bytes); return { copied: true }; },
    },
    {
      name: 'easyshot.history.delete', description: 'Delete a screenshot from EasyShot history.', inputSchema: { id, confirm }, risk: 'high', execution: 'job',
      handler: async args => { requireConfirmation(args.confirm); await dependencies.deleteCapture(args.id); return { deleted: true, id: args.id }; },
    },
  ];
}
