import type { OcrLanguage, RecognitionPreferences } from './model.js';
import { parseShortcutAccelerator } from './shortcuts.ts';

export const ocrLanguages: { id: OcrLanguage; label: string }[] = [
  { id: 'eng', label: 'English' }, { id: 'chi_sim', label: '简体中文' },
  { id: 'jpn', label: '日语' }, { id: 'kor', label: '韩语' }, { id: 'chi_tra', label: '繁體中文' },
  { id: 'fra', label: 'Français' }, { id: 'deu', label: 'Deutsch' }, { id: 'spa', label: 'Español' },
  { id: 'por', label: 'Português' }, { id: 'ita', label: 'Italiano' }, { id: 'rus', label: 'Русский' },
  { id: 'ukr', label: 'Українська' }, { id: 'ara', label: 'العربية' }, { id: 'tha', label: 'ภาษาไทย' },
  { id: 'vie', label: 'Tiếng Việt' },
];
export function defaultRecognitionPreferences(): RecognitionPreferences {
  return { languages: ['eng', 'chi_sim'], ocrAction: 'review', qrAction: 'review' };
}

export function parseOcrLanguages(value: unknown): OcrLanguage[] {
  if (!Array.isArray(value) || !value.length || value.length > 5) throw new Error('请选择 1 至 5 个识别语言');
  const result = value.map(id => {
    const language = ocrLanguages.find(language => language.id === id);
    if (!language) throw new Error('包含不支持的识别语言');
    return language.id;
  });
  if (new Set(result).size !== result.length) throw new Error('识别语言不能重复');
  return result;
}

export function parseRecognitionPreferences(value: unknown): RecognitionPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的识别偏好');
  const p = value as Record<string, unknown>;
  const languages = parseOcrLanguages(p.languages);
  if ((p.ocrAction !== 'review' && p.ocrAction !== 'copy') || (p.qrAction !== 'review' && p.qrAction !== 'copy')) throw new Error('无效的识别后动作');
  return { languages, ocrAction: p.ocrAction, qrAction: p.qrAction };
}

// Recognition shortcuts used to live in this file. They now belong to the shortcut store; this
// reads the old field once so a saved OCR/QR binding survives the move instead of silently vanishing.
export function legacyRecognitionShortcuts(value: unknown): { ocr: string; qr: string } | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const shortcuts = (value as Record<string, unknown>).shortcuts;
  if (!shortcuts || typeof shortcuts !== 'object' || Array.isArray(shortcuts)) return undefined;
  const raw = shortcuts as Record<string, unknown>;
  const ocr = typeof raw.ocr === 'string' ? parseShortcutAccelerator(raw.ocr) ?? '' : '';
  const qr = typeof raw.qr === 'string' ? parseShortcutAccelerator(raw.qr) ?? '' : '';
  return ocr || qr ? { ocr, qr } : undefined;
}
