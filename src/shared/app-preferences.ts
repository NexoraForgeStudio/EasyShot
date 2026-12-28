import type {
  AfterCapturePreferences, AnnotationDefaults, AppPreferences, ArrowStyle, CaptureDetailPreferences,
  HistoryDisplayPreferences, NamingKind, RedactionMode,
} from './model.js';
import { parseColor } from './colors.ts';
import { parseTextVisual } from './text-style.ts';

export const namingTokens = ['date', 'time', 'kind', 'app'] as const;
export type NamingToken = (typeof namingTokens)[number];

const drawingTools = ['arrow', 'line', 'rectangle', 'ellipse', 'freehand', 'text', 'counter', 'highlight', 'spotlight', 'redact'] as const;
const arrowStyles: readonly ArrowStyle[] = ['solid', 'open', 'double', 'curve'];
const redactionModes: readonly RedactionMode[] = ['opaque', 'blur', 'box-blur', 'pixelate', 'random-pixelate'];
const forbiddenName = /[\\/:*?"<>|\u0000-\u001f]/;

export function defaultAppPreferences(): AppPreferences {
  return {
    naming: { template: 'EasyShot-{date}-{time}' },
    afterCapture: { copyToClipboard: false, saveAutomatically: false, showQuickAccess: true, openEditor: false },
    details: { format: 'png', quality: 92 },
    historyDisplay: { filter: 'all', thumbnailSize: 'comfortable' },
    annotation: {
      tool: 'arrow', color: '#ed5b45', stroke: 6, arrowStyle: 'solid', textVisual: 'plain', shapeFilled: false,
      highlightColor: '#ffe066', highlightOpacity: 35, redactionMode: 'opaque', redactionStrength: 12,
    },
  };
}

function object(value: unknown, name: string, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !keys.includes(key))
    || keys.some(key => !(key in value))) throw new Error(`${name}格式无效`);
  return value as Record<string, unknown>;
}

function flag(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${name}必须为开或关`);
  return value;
}

function whole(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name}须为 ${min}–${max} 的整数`);
  }
  return value;
}

function one<T extends string>(value: unknown, name: string, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw new Error(`${name}设置无效`);
  return value as T;
}

export function parseNamingTemplate(value: unknown): string {
  if (typeof value !== 'string') throw new Error('文件命名模板必须为文本');
  const template = value.trim();
  if (!template || template.length > 80) throw new Error('文件命名模板须为 1–80 个字符');
  if (forbiddenName.test(template)) throw new Error('文件命名模板不能包含路径分隔符或 \\ / : * ? " < > |');
  if (template.startsWith('.') || /[. ]$/.test(template)) throw new Error('文件命名模板不能以点或空格开头或结尾');
  const stripped = template.replace(/\{([a-z]+)\}/g, (_match, token: string) => {
    if (!namingTokens.includes(token as NamingToken)) throw new Error(`文件命名模板包含未知占位符 {${token}}`);
    return '';
  });
  if (/[{}]/.test(stripped)) throw new Error('文件命名模板的占位符必须写成 {date}、{time}、{kind} 或 {app}');
  return template;
}

export function parseAppPreferences(value: unknown): AppPreferences {
  const root = object(value, '应用偏好', ['naming', 'afterCapture', 'details', 'historyDisplay', 'annotation']);
  const naming = object(root.naming, '命名偏好', ['template']);
  const after = object(root.afterCapture, '截图后动作', ['copyToClipboard', 'saveAutomatically', 'showQuickAccess', 'openEditor']);
  const details = object(root.details, '截图细节', ['format', 'quality']);
  const history = object(root.historyDisplay, '历史显示', ['filter', 'thumbnailSize']);
  const annotation = object(root.annotation, '标注默认值',
    ['tool', 'color', 'stroke', 'arrowStyle', 'textVisual', 'shapeFilled', 'highlightColor', 'highlightOpacity', 'redactionMode', 'redactionStrength']);
  return {
    naming: { template: parseNamingTemplate(naming.template) },
    afterCapture: {
      copyToClipboard: flag(after.copyToClipboard, '截图后复制'),
      saveAutomatically: flag(after.saveAutomatically, '截图后自动保存'),
      showQuickAccess: flag(after.showQuickAccess, '截图后显示浮窗'),
      openEditor: flag(after.openEditor, '截图后打开编辑器'),
    } satisfies AfterCapturePreferences,
    details: {
      format: one(details.format, '默认图片格式', ['png', 'jpeg'] as const),
      quality: whole(details.quality, 'JPEG 质量', 70, 100),
    } satisfies CaptureDetailPreferences,
    historyDisplay: {
      filter: one(history.filter, '历史默认筛选', ['all', 'image', 'recording'] as const),
      thumbnailSize: one(history.thumbnailSize, '历史缩略图尺寸', ['compact', 'comfortable'] as const),
    } satisfies HistoryDisplayPreferences,
    annotation: {
      tool: one(annotation.tool, '默认标注工具', drawingTools),
      color: parseColor(annotation.color),
      stroke: whole(annotation.stroke, '默认线条粗细', 2, 12),
      arrowStyle: one(annotation.arrowStyle, '默认箭头样式', arrowStyles),
      textVisual: parseTextVisual(annotation.textVisual),
      shapeFilled: flag(annotation.shapeFilled, '默认实心填充'),
      highlightColor: parseColor(annotation.highlightColor),
      highlightOpacity: whole(annotation.highlightOpacity, '默认荧光笔不透明度', 10, 80),
      redactionMode: one(annotation.redactionMode, '默认打码类型', redactionModes),
      redactionStrength: whole(annotation.redactionStrength, '默认打码强度', 1, 64),
    } satisfies AnnotationDefaults,
  };
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

/** Expands the naming template and strips anything a file system would refuse. */
export function fileNameFor(template: string, kind: NamingKind, labels: { image: string; recording: string }, date = new Date()): string {
  const values: Record<NamingToken, string> = {
    date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    time: `${pad(date.getHours())}.${pad(date.getMinutes())}.${pad(date.getSeconds())}`,
    kind: kind === 'image' ? labels.image : labels.recording,
    app: 'EasyShot',
  };
  const rendered = parseNamingTemplate(template).replace(/\{([a-z]+)\}/g, (_match, token: NamingToken) => values[token]);
  return rendered.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120);
}
