import { z } from 'zod/v4';
import type { EditorDocument, ImageExportOptions } from '../src/shared/model.ts';
import { parseImageExport } from '../src/shared/image-export.ts';
import { AiProjectStore } from './ai-projects.ts';
import { applyEditorOperations, type EditorOperation } from './ai-editor.ts';
import type { ArtifactStore } from './ai-artifacts.ts';
import type { McpToolDefinition } from './mcp.ts';

const projectId = z.string().uuid();
const document = z.record(z.string(), z.unknown());
const revision = z.number().int().min(1);
const operation = z.discriminatedUnion('type', [
  z.object({ type: z.literal('annotation.add'), annotation: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal('annotation.update'), id: z.string().min(1).max(100), patch: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal('annotation.remove'), id: z.string().min(1).max(100) }),
  z.object({ type: z.literal('annotation.clear') }),
  z.object({ type: z.literal('crop.set'), rect: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal('frame.set'), frame: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal('flip.set'), flip: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal('mockup.set'), mockup: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal('spotlight.set'), opacity: z.number() }),
]);

export interface EditorRenderDependencies {
  exportProject: (document: EditorDocument, options: ImageExportOptions, signal: AbortSignal) => Promise<Buffer>;
}

export function createEditorTools(store: AiProjectStore, renderer: EditorRenderDependencies, artifacts?: ArtifactStore): McpToolDefinition[] {
  return [
    { name: 'easyshot.project.create', description: 'Create a managed EasyShot editor project from a complete document.', inputSchema: { name: z.string().min(1).max(300), document }, risk: 'medium' as const,
      handler: async (args: any) => store.create(args.name, args.document as EditorDocument) },
    { name: 'easyshot.project.list', description: 'List managed projects and their optimistic revisions.', inputSchema: { limit: z.number().int().min(1).max(500).default(100) }, risk: 'low' as const,
      handler: async (args: any) => ({ items: (await store.list()).slice(0, args.limit) }) },
    { name: 'easyshot.project.get', description: 'Open a managed project by opaque ID.', inputSchema: { id: projectId }, risk: 'low' as const,
      handler: async (args: any) => store.get(args.id) },
    { name: 'easyshot.project.edit', description: 'Apply validated structured editor operations to a managed project.', inputSchema: { id: projectId, revision, operations: z.array(operation).min(1).max(2000) }, risk: 'medium' as const,
      handler: async (args: any) => {
        const current = await store.get(args.id);
        const next = applyEditorOperations(current.project.document, args.operations as EditorOperation[]);
        return store.update(args.id, args.revision, next);
      } },
    { name: 'easyshot.project.update', description: 'Replace a managed project document when its revision matches.', inputSchema: { id: projectId, revision, document }, risk: 'medium' as const,
      handler: async (args: any) => store.update(args.id, args.revision, args.document as EditorDocument) },
    { name: 'easyshot.project.export', description: 'Render and export a managed project using EasyShot\'s full editor renderer.', inputSchema: {
      projectId, format: z.enum(['png', 'jpeg']).default('png'), width: z.number().int().min(1).max(8192).optional(),
      height: z.number().int().min(1).max(8192).optional(), quality: z.number().int().min(1).max(100).default(92),
      name: z.string().min(1).max(120).optional(), idempotencyKey: z.string().min(1).max(120).optional(),
    }, risk: 'low' as const, execution: 'job' as const,
      handler: async (args: any, context: any) => {
        if (!artifacts) throw new Error('Artifact storage is not configured');
        const current = await store.get(args.projectId);
        const options = parseImageExport(args, { width: current.width + (current.project.document.frame?.padding ?? 0) * 2, height: current.height + (current.project.document.frame?.padding ?? 0) * 2 });
        context.progress(0.2, 'Rendering editor project');
        const bytes = await renderer.exportProject(current.project.document, options, context.signal);
        const artifact = await artifacts.put(args.name ?? `project-export.${options.format === 'jpeg' ? 'jpg' : 'png'}`, bytes, options.format === 'jpeg' ? 'image/jpeg' : 'image/png');
        return { artifact, width: options.width, height: options.height, format: options.format, revision: current.revision };
      } },
    { name: 'easyshot.project.delete', description: 'Permanently delete a managed EasyShot project.', inputSchema: { id: projectId, confirm: z.literal(true) }, risk: 'high' as const,
      handler: async (args: any) => {
        if (args.confirm !== true) throw new Error('Deletion requires confirm: true');
        return { deleted: await store.delete(args.id), id: args.id };
      } },
  ];
}
