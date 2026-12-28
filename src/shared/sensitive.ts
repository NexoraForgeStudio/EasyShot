import type { OcrTextLine, Rect } from './model.js';

export type SensitiveKind = 'email' | 'url' | 'phone' | 'card' | 'id-card' | 'credential' | 'token';

export interface SensitiveHit { kind: SensitiveKind; value: string }

// Vision reports one box per recognized line, so a match redacts the whole line it was found on.
// Over-redacting a neighbouring word on that line is the safe side of the trade-off.
export interface OcrLine extends Rect { text: string }

interface Rule {
  kind: SensitiveKind;
  pattern: RegExp;
  accept?: (value: string) => boolean;
}

const cardPrefix = /^(?:4|5[1-5]|2[2-7]|3[47]|3[068]|6(?:011|5|4[4-9])|35)/;

const rules: readonly Rule[] = [
  { kind: 'email', pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g },
  { kind: 'url', pattern: /(?:https?:\/\/|www\.)[^\s"'<>，。；：、）】]+/gi, accept: value => /[.:/]/.test(value.replace(/^https?:\/\//i, '').replace(/^www\./i, '')) },
  { kind: 'phone', pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
  { kind: 'phone', pattern: /(?<!\d)0\d{2,3}[ -]\d{7,8}(?!\d)/g },
  { kind: 'phone', pattern: /(?<![\w+])\+\d{1,3}[ -]?\d{6,14}(?!\d)/g },
  { kind: 'card', pattern: /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g, accept: value => luhn(value) && cardPrefix.test(value.replace(/\D/g, '')) },
  { kind: 'id-card', pattern: /(?<![0-9A-Za-z])\d{17}[\dXx](?![0-9A-Za-z])/g, accept: chineseId },
  { kind: 'credential', pattern: /(?:password|passwd|pwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)\s*[:=：]\s*\S+/gi },
  { kind: 'credential', pattern: /(?:密码|口令|密钥|秘钥|令牌|验证码)\s*[:：=]\s*\S+/g },
  { kind: 'token', pattern: /authorization\s*:\s*bearer\s+[A-Za-z0-9._~+/=-]+/gi },
  { kind: 'token', pattern: /(?<![0-9A-Z])(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/g },
  { kind: 'token', pattern: /(?<![0-9A-Za-z])gh[pousr]_[A-Za-z0-9]{36,}(?![0-9A-Za-z])/g },
  { kind: 'token', pattern: /(?<![0-9A-Za-z])xox[baprs]-[A-Za-z0-9-]{10,}(?![0-9A-Za-z])/g },
  { kind: 'token', pattern: /(?<![0-9A-Za-z])(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}(?![0-9A-Za-z])/g },
  { kind: 'token', pattern: /(?<![0-9A-Za-z])sk-[A-Za-z0-9_-]{20,}(?![0-9A-Za-z])/g },
  { kind: 'token', pattern: /(?<![0-9A-Za-z])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?![0-9A-Za-z])/g },
];

function luhn(value: string): boolean {
  const digits = value.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let index = digits.length - 1, double = false; index >= 0; index--, double = !double) {
    let digit = Number(digits[index]);
    if (double) { digit *= 2; if (digit > 9) digit -= 9; }
    sum += digit;
  }
  return sum % 10 === 0;
}

function chineseId(value: string): boolean {
  const digits = value.toUpperCase(), weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  if (!/^\d{17}[\dX]$/.test(digits)) return false;
  let sum = 0;
  for (let index = 0; index < 17; index++) sum += Number(digits[index]) * weights[index];
  return '10X98765432'[sum % 11] === digits[17];
}

function clean(kind: SensitiveKind, value: string): string {
  const trimmed = value.trim();
  return kind === 'url' ? trimmed.replace(/[.,;:!?)\]}>）】。，；：、]+$/, '') : trimmed;
}

export function findSensitive(text: string): SensitiveHit[] {
  const hits: SensitiveHit[] = [], seen = new Set<string>();
  for (const rule of rules) {
    for (const match of text.matchAll(rule.pattern)) {
      const value = clean(rule.kind, match[0]);
      if (!value || rule.accept && !rule.accept(value)) continue;
      const key = `${rule.kind}:${value}`;
      if (seen.has(key)) continue;
      seen.add(key); hits.push({ kind: rule.kind, value });
    }
  }
  return hits;
}

// Vision returns `text` as the newline-joined candidates and `lines` in the same order, so index i of
// one belongs to index i of the other.
export function ocrTextLines(text: string, lines: readonly OcrTextLine[]): OcrLine[] {
  const parts = text ? text.split('\n') : [];
  return lines.map((line, index) => ({ x: line.x, y: line.y, width: line.width, height: line.height, text: parts[index] ?? '' }));
}

export function sensitiveRegions(lines: readonly OcrLine[], padding = 3): Rect[] {
  if (!Number.isFinite(padding) || padding < 0 || padding > 64) throw new Error('打码边距无效');
  const found: Rect[] = [];
  for (const line of lines) {
    if (line.width <= 0 || line.height <= 0 || !line.text || !findSensitive(line.text).length) continue;
    found.push({ x: line.x - padding, y: line.y - padding, width: line.width + padding * 2, height: line.height + padding * 2 });
  }
  return merge(found);
}

function touches(a: Rect, b: Rect, gap = 2): boolean {
  return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;
}

// Merging keeps the annotation count low: adjacent matched lines become one cover instead of dozens.
function merge(rects: Rect[]): Rect[] {
  const result = rects.slice().sort((a, b) => a.y - b.y || a.x - b.x);
  let merged = true;
  while (merged) {
    merged = false;
    for (let left = 0; left < result.length && !merged; left++) {
      for (let right = left + 1; right < result.length; right++) {
        if (!touches(result[left], result[right])) continue;
        const a = result[left], b = result[right];
        const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
        result[left] = { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
        result.splice(right, 1); merged = true; break;
      }
    }
  }
  return result;
}
