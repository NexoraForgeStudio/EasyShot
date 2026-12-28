import { z } from 'zod/v4';
import { parseSettingsBundle } from '../src/shared/settings-bundle.ts';
import type { ArtifactStore } from './ai-artifacts.ts';
import type { McpToolDefinition } from './mcp.ts';

export interface AppToolDependencies {
  getSettings: () => Promise<unknown>;
  applySettings: (settings: unknown) => Promise<unknown>;
  listPresets: () => Promise<{ frame: unknown[]; text: unknown[]; colors: unknown[] }>;
  saveFramePreset: (name: string, value: unknown) => Promise<unknown>;
  removeFramePreset: (id: string) => Promise<unknown>;
  saveTextPreset: (name: string, value: unknown) => Promise<unknown>;
  removeTextPreset: (id: string) => Promise<unknown>;
  saveColor: (value: unknown) => Promise<unknown>;
  removeColor: (value: unknown) => Promise<unknown>;
  diagnostics: () => Promise<unknown>;
  quickAccess: () => Promise<unknown>;
  setQuickAccess: (enabled: boolean | undefined, preferences: unknown) => Promise<unknown>;
  startRecording: (mode: 'screen' | 'window' | 'region') => Promise<void>;
  startScroll: () => Promise<void>;
  showWindow: () => Promise<void>;
  decodeQr: (bytes: Buffer) => Promise<string | null>;
}

const id = z.string().uuid();
const confirm = z.literal(true);

function requireConfirmation(value: unknown): void {
  if (value !== true) throw new Error('This operation requires explicit confirmation; pass confirm: true');
}

export function createAppTools(dependencies: AppToolDependencies, artifacts?: ArtifactStore): McpToolDefinition[] {
  return [
    { name: 'easyshot.settings.get', description: 'Read the current validated EasyShot settings bundle.', inputSchema: {}, risk: 'low', handler: async () => ({ settings: await dependencies.getSettings() }) },
    { name: 'easyshot.settings.apply', description: 'Validate and apply a complete EasyShot settings bundle.', inputSchema: { settings: z.record(z.string(), z.unknown()), confirm }, risk: 'high', handler: async args => {
      requireConfirmation(args.confirm);
      return { settings: await dependencies.applySettings(parseSettingsBundle(args.settings)) };
    } },
    { name: 'easyshot.presets.list', description: 'List frame presets, text presets and the color palette.', inputSchema: {}, risk: 'low', handler: async () => dependencies.listPresets() },
    { name: 'easyshot.presets.frame.save', description: 'Save a validated frame preset.', inputSchema: { name: z.string().min(1).max(40), frame: z.record(z.string(), z.unknown()) }, risk: 'medium', handler: async args => ({ presets: await dependencies.saveFramePreset(args.name, args.frame) }) },
    { name: 'easyshot.presets.frame.delete', description: 'Delete a frame preset by managed ID.', inputSchema: { id }, risk: 'medium', handler: async args => ({ presets: await dependencies.removeFramePreset(args.id) }) },
    { name: 'easyshot.presets.text.save', description: 'Save a validated text preset.', inputSchema: { name: z.string().min(1).max(40), style: z.record(z.string(), z.unknown()) }, risk: 'medium', handler: async args => ({ presets: await dependencies.saveTextPreset(args.name, args.style) }) },
    { name: 'easyshot.presets.text.delete', description: 'Delete a text preset by managed ID.', inputSchema: { id }, risk: 'medium', handler: async args => ({ presets: await dependencies.removeTextPreset(args.id) }) },
    { name: 'easyshot.presets.color.save', description: 'Add a color to the palette.', inputSchema: { color: z.string().regex(/^#[0-9a-f]{6}$/i) }, risk: 'medium', handler: async args => ({ colors: await dependencies.saveColor(args.color) }) },
    { name: 'easyshot.presets.color.delete', description: 'Remove a color from the palette.', inputSchema: { color: z.string().regex(/^#[0-9a-f]{6}$/i) }, risk: 'medium', handler: async args => ({ colors: await dependencies.removeColor(args.color) }) },
    { name: 'easyshot.diagnostics.get', description: 'Read app version, platform, storage counts and permission status without local filesystem paths.', inputSchema: {}, risk: 'low', handler: async () => dependencies.diagnostics() },
    { name: 'easyshot.quick-access.get', description: 'Read Quick Access preferences.', inputSchema: {}, risk: 'low', handler: async () => dependencies.quickAccess() },
    { name: 'easyshot.quick-access.set', description: 'Change Quick Access enablement or preferences.', inputSchema: { enabled: z.boolean().optional(), preferences: z.record(z.string(), z.unknown()).optional(), confirm }, risk: 'medium', handler: async args => {
      requireConfirmation(args.confirm);
      if (args.enabled === undefined && args.preferences === undefined) throw new Error('Provide enabled or preferences');
      return { quickAccess: await dependencies.setQuickAccess(args.enabled, args.preferences) };
    } },
    { name: 'easyshot.app.show', description: 'Show and focus the EasyShot main window.', inputSchema: {}, risk: 'low', handler: async () => { await dependencies.showWindow(); return { shown: true }; } },
    { name: 'easyshot.recording.start', description: 'Open the confirmed desktop recording workflow for a screen, window, or region; the user completes permissions and countdown in the UI.', inputSchema: { mode: z.enum(['screen', 'window', 'region']).default('screen'), confirm }, risk: 'high', handler: async args => {
      requireConfirmation(args.confirm);await dependencies.startRecording(args.mode);return { requested: true, mode: args.mode };
    } },
    { name: 'easyshot.scroll.start', description: 'Open the desktop long-screenshot setup; the user selects the target and confirms stitching in the UI.', inputSchema: { confirm }, risk: 'high', handler: async args => {
      requireConfirmation(args.confirm);await dependencies.startScroll();return { requested: true };
    } },
    { name: 'easyshot.qr.decode', description: 'Decode a QR code from a managed image artifact.', inputSchema: { artifactId: id }, risk: 'low', execution: 'job', handler: async args => {
      if (!artifacts) throw new Error('Managed artifacts are unavailable');
      const stored = await artifacts.read(args.artifactId);
      if (!stored) throw new Error('产物不存在');
      if (!stored.artifact.mimeType.startsWith('image/')) throw new Error('产物不是图片');
      const text = await dependencies.decodeQr(stored.data);
      return { text, found: text !== null };
    } },
  ];
}
