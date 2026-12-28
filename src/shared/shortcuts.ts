export const shortcutActions = [
  'region', 'fullscreen', 'activeWindow', 'repeat', 'scroll', 'show', 'sourcePicker',
  'ocr', 'qr', 'annotate', 'whiteboard', 'combine', 'pickColor', 'recordBar', 'editVideo', 'history',
  'pinsToggle', 'pinsUnlock', 'pinsClose', 'quickRestore',
  'recordScreen', 'recordWindow', 'recordRegion', 'recordPause', 'recordStop',
] as const;
export type ShortcutAction = typeof shortcutActions[number];
export type ShortcutPreferences = { shortcuts: Record<ShortcutAction, string> };

const defaultAccelerators: Record<ShortcutAction, string> = {
  region: 'CommandOrControl+Shift+2',
  fullscreen: 'CommandOrControl+Alt+F',
  activeWindow: 'CommandOrControl+Alt+S',
  repeat: 'CommandOrControl+Alt+R',
  scroll: 'CommandOrControl+Alt+X',
  show: 'CommandOrControl+Shift+1',
  sourcePicker: '',
  ocr: 'CommandOrControl+Alt+T',
  qr: 'CommandOrControl+Alt+B',
  annotate: '',
  whiteboard: 'CommandOrControl+Alt+W',
  combine: '',
  pickColor: 'CommandOrControl+Alt+C',
  recordBar: 'CommandOrControl+Alt+Z',
  editVideo: '',
  history: '',
  pinsToggle: '',
  pinsUnlock: '',
  pinsClose: '',
  quickRestore: '',
  recordRegion: '',
  recordScreen: '',
  recordWindow: '',
  recordPause: 'CommandOrControl+Alt+1',
  recordStop: 'CommandOrControl+Alt+2',
};

// The defaults each stored file version shipped with, frozen on purpose. A file that still matches its
// own version verbatim has never been rebound, which is the only case where an upgrade may adopt the
// current defaults; anything else keeps the owner's bytes and only gains the actions it never had.
const legacyDefaultAccelerators: Record<number, Record<string, string>> = {
  1: {
    region: 'CommandOrControl+Shift+2', repeat: '', scroll: 'CommandOrControl+Shift+0', show: 'CommandOrControl+Shift+1', ocr: '', qr: '',
    recordRegion: 'Control+Shift+4', recordScreen: 'Control+Shift+5', recordWindow: 'Control+Shift+6', recordPause: 'CommandOrControl+Shift+7', recordStop: 'CommandOrControl+Shift+8',
  },
  2: {
    region: 'CommandOrControl+Shift+2', fullscreen: '', activeWindow: '', repeat: '', scroll: 'CommandOrControl+Shift+0', show: 'CommandOrControl+Shift+1', ocr: '', qr: '',
    recordRegion: 'Control+Shift+4', recordScreen: 'Control+Shift+5', recordWindow: 'Control+Shift+6', recordPause: 'CommandOrControl+Shift+7', recordStop: 'CommandOrControl+Shift+8',
  },
  3: {
    region: 'CommandOrControl+Shift+2', fullscreen: 'Command+Control+Shift+F', activeWindow: 'Command+Control+Shift+W',
    repeat: 'Command+Control+Shift+P', scroll: 'CommandOrControl+Shift+0', show: 'CommandOrControl+Shift+1',
    sourcePicker: 'Command+Control+Shift+S', ocr: 'Command+Control+Shift+T', qr: 'Command+Control+Shift+B',
    annotate: 'Command+Control+Shift+A', combine: 'Command+Control+Shift+M', pickColor: 'Command+Control+Shift+C',
    recordBar: 'Command+Control+Shift+R', editVideo: 'Command+Control+Shift+V', history: 'Command+Control+Shift+H',
    pinsToggle: 'Command+Control+Shift+I', pinsUnlock: 'Command+Control+Shift+L', pinsClose: 'Command+Control+Shift+X',
    quickRestore: 'Command+Control+Shift+U', recordScreen: 'Control+Shift+5', recordWindow: 'Control+Shift+6',
    recordRegion: 'Control+Shift+4', recordPause: 'CommandOrControl+Shift+7', recordStop: 'CommandOrControl+Shift+8',
  },
  4: {
    region: 'Control+Shift+A', fullscreen: 'Control+Shift+D', activeWindow: 'Control+Shift+S',
    repeat: 'Control+Shift+R', scroll: 'Control+Shift+W', show: 'Control+Shift+Q', sourcePicker: '',
    ocr: 'Control+Shift+E', qr: '', annotate: '', combine: '', pickColor: 'Control+Shift+C',
    recordBar: 'Control+Shift+Z', editVideo: '', history: '', pinsToggle: '', pinsUnlock: '',
    pinsClose: '', quickRestore: '', recordScreen: '', recordWindow: '', recordRegion: '',
    recordPause: 'Control+Shift+1', recordStop: 'Control+Shift+2',
  },
  // Version 5 shipped before the whiteboard existed, so it is the one stored version whose defaults
  // legitimately lack the action; this row is what an untouched v5 file still looks like on disk.
  5: {
    region: 'CommandOrControl+Shift+2', fullscreen: 'CommandOrControl+Alt+F', activeWindow: 'CommandOrControl+Alt+S',
    repeat: 'CommandOrControl+Alt+R', scroll: 'CommandOrControl+Alt+X', show: 'CommandOrControl+Shift+1', sourcePicker: '',
    ocr: 'CommandOrControl+Alt+T', qr: 'CommandOrControl+Alt+B', annotate: '', combine: '', pickColor: 'CommandOrControl+Alt+C',
    recordBar: 'CommandOrControl+Alt+Z', editVideo: '', history: '', pinsToggle: '', pinsUnlock: '',
    pinsClose: '', quickRestore: '', recordScreen: '', recordWindow: '', recordRegion: '',
    recordPause: 'CommandOrControl+Alt+1', recordStop: 'CommandOrControl+Alt+2',
  },
};

export function defaultShortcutPreferences(): ShortcutPreferences {
  return { shortcuts: { ...defaultAccelerators } };
}

const modifierTokens = ['CommandOrControl', 'Command', 'Control', 'Alt', 'Shift'] as const;
const namedKeys = new Set([
  'Up', 'Down', 'Left', 'Right', 'Space', 'Tab', 'Enter', 'Backspace', 'Delete', 'Insert',
  'Home', 'End', 'PageUp', 'PageDown',
]);
const punctuationKeys = new Set([',', '.', '/', ';', "'", '[', ']', '-', '=', '`']);
const functionKey = /^F(?:[1-9]|1[0-9]|2[0-4])$/;

function keyToken(value: string): string | undefined {
  if (/^[A-Z]$/.test(value) || /^[0-9]$/.test(value) || functionKey.test(value) || namedKeys.has(value) || punctuationKeys.has(value)) return value;
  return undefined;
}

export function parseShortcutAccelerator(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  const parts = value.split('+');
  if (parts.length > 5 || parts.some(part => !part)) return undefined;
  const key = keyToken(parts[parts.length - 1]!);
  if (!key) return undefined;
  const modifiers = parts.slice(0, -1);
  if (new Set(modifiers).size !== modifiers.length || modifiers.some(modifier => !modifierTokens.includes(modifier as typeof modifierTokens[number]))) return undefined;
  const primary = modifiers.some(modifier => modifier === 'CommandOrControl' || modifier === 'Command' || modifier === 'Control');
  if (!primary && !functionKey.test(key)) return undefined;
  const ordered = modifierTokens.filter(modifier => modifiers.includes(modifier));
  return [...ordered, key].join('+');
}

// Older files predate actions that were added later, so their absence is a missing key rather than a
// corrupt file; everything they do carry still has to pass the strict parse.
export function migrateShortcutPreferences(value: unknown, version = 1): ShortcutPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的快捷键设置');
  const shortcuts = (value as Record<string, unknown>).shortcuts;
  if (!shortcuts || typeof shortcuts !== 'object' || Array.isArray(shortcuts)) throw new Error('无效的快捷键设置');
  const stored = shortcuts as Record<string, unknown>;
  const shipped = legacyDefaultAccelerators[version];
  if (shipped && Object.keys(stored).every(key => key in shipped) && Object.entries(shipped).every(([key, accelerator]) => stored[key] === accelerator)) {
    return defaultShortcutPreferences();
  }
  const filled: Record<string, unknown> = { ...stored };
  for (const action of shortcutActions) if (!(action in filled)) filled[action] = defaultAccelerators[action];
  return parseShortcutPreferences({ shortcuts: filled });
}

export function parseShortcutPreferences(value: unknown): ShortcutPreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的快捷键设置');
  const shortcuts = (value as Record<string, unknown>).shortcuts;
  if (!shortcuts || typeof shortcuts !== 'object' || Array.isArray(shortcuts)) throw new Error('无效的快捷键设置');
  const entries = shortcuts as Record<string, unknown>;
  if (Object.keys(entries).some(key => !shortcutActions.includes(key as ShortcutAction))) throw new Error('快捷键设置包含未知操作');
  const result = {} as Record<ShortcutAction, string>;
  const used = new Map<string, ShortcutAction>();
  for (const action of shortcutActions) {
    const raw = entries[action];
    if (typeof raw !== 'string') throw new Error(`缺少「${action}」的快捷键`);
    if (!raw) { result[action] = ''; continue; }
    const accelerator = parseShortcutAccelerator(raw);
    if (!accelerator) throw new Error(`快捷键 ${raw} 格式无效，需包含 Command/Ctrl 或使用 F1–F24`);
    const duplicate = used.get(accelerator);
    if (duplicate) throw new Error(`快捷键 ${accelerator} 被「${duplicate}」与「${action}」同时使用`);
    used.set(accelerator, action);
    result[action] = accelerator;
  }
  return { shortcuts: result };
}

export function seedShortcutPreferences(legacy?: { ocr: string; qr: string } | null): ShortcutPreferences {
  const defaults = defaultShortcutPreferences().shortcuts;
  const result = defaultShortcutPreferences().shortcuts;
  for (const action of ['recordScreen', 'recordWindow', 'recordRegion', 'recordPause', 'recordStop'] as const) result[action] = '';
  const taken = new Set(Object.values(result).filter(Boolean));
  const legacyOcr = parseShortcutAccelerator(legacy?.ocr), legacyQr = parseShortcutAccelerator(legacy?.qr);
  if (legacyOcr && !taken.has(legacyOcr)) { result.ocr = legacyOcr; taken.add(legacyOcr); }
  if (legacyQr && !taken.has(legacyQr)) { result.qr = legacyQr; taken.add(legacyQr); }
  for (const action of ['recordScreen', 'recordWindow', 'recordRegion', 'recordPause', 'recordStop'] as const) {
    const accelerator = defaults[action];
    if (!taken.has(accelerator)) { result[action] = accelerator; taken.add(accelerator); }
  }
  return { shortcuts: result };
}

// Records the keys the user is physically pressing. event.code is authoritative so Shift+1 still
// becomes the "1" key instead of the "!" character, and Option+letter cannot smuggle in a symbol.
export function acceleratorFromKeyboard(
  event: { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean },
  mac: boolean,
): string | undefined {
  const key = keyboardKey(event.code, event.key);
  if (!key) return undefined;
  if (!mac && event.metaKey) return undefined;
  const modifiers: string[] = [];
  if (mac ? event.metaKey : event.ctrlKey) modifiers.push('CommandOrControl');
  if (mac && event.ctrlKey) modifiers.push('Control');
  if (event.altKey) modifiers.push('Alt');
  if (event.shiftKey) modifiers.push('Shift');
  const primary = modifiers.includes('CommandOrControl') || modifiers.includes('Control');
  if (!primary && !functionKey.test(key)) return undefined;
  return [...modifiers, key].join('+');
}

function keyboardKey(code: string | undefined, key: string): string | undefined {
  if (code) {
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    if (functionKey.test(code)) return code;
    const named: Record<string, string> = {
      ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
      Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Insert: 'Insert',
      Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
      Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Backquote: '`',
    };
    if (named[code]) return named[code];
    return undefined;
  }
  if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(key)) return key;
  if (/^[a-zA-Z]$/.test(key)) return key.toUpperCase();
  if (/^[0-9]$/.test(key)) return key;
  const named: Record<string, string> = { ' ': 'Space', Spacebar: 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' };
  return named[key] ?? (punctuationKeys.has(key) ? key : undefined);
}


export function shortcutParts(value: string, mac: boolean): string[] {
  if (!value) return [];
  const parts = value.split('+');
  return parts.map(part => {
    if (part === 'CommandOrControl') return mac ? '⌘' : 'Ctrl';
    if (part === 'Command') return mac ? '⌘' : 'Cmd';
    if (part === 'Control') return mac ? '⌃' : 'Ctrl';
    if (part === 'Alt') return mac ? '⌥' : 'Alt';
    if (part === 'Shift') return mac ? '⇧' : 'Shift';
    if (part === 'Up') return '↑';
    if (part === 'Down') return '↓';
    if (part === 'Left') return '←';
    if (part === 'Right') return '→';
    return part;
  });
}

// Each host takes some combinations for itself before we can reach them, and Electron still reports a
// successful registration, so the editor warns instead of silently promising those keys. macOS keeps
// ⌘⇧3/4/5 for its screenshot tools. Windows keeps Alt+F4 for the focused window, Ctrl+Alt+Del for the
// secure attention sequence, and every Start-key combination — carried as `Command`, the one modifier
// the on-screen recorder cannot press but an imported file can hold.
const reservedByMac = /^CommandOrControl\+Shift\+[345]$/;
const reservedByWindows = /^(?:Alt\+F4|(?:CommandOrControl|Control)\+Alt\+Delete|Command\+.+)$/;

export function systemReservedShortcut(value: string, mac: boolean): boolean {
  return (mac ? reservedByMac : reservedByWindows).test(value);
}
