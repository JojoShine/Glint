import { isWindows } from './tauri-bridge';

const CODE_MAP: Record<string, string> = {
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
};

export function formatKeyEventToShortcut(e: {
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  key: string;
  code: string;
}): string | null {
  const mods: string[] = [];
  if (e.metaKey) mods.push('Cmd');
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');

  if (
    ['Meta', 'Control', 'Alt', 'Shift'].includes(e.key) ||
    e.code.startsWith('Meta') ||
    e.code.startsWith('Control') ||
    e.code.startsWith('Alt') ||
    e.code.startsWith('Shift')
  ) {
    return null;
  }
  if (mods.length === 0) return null;

  let keyToken: string | null = null;
  if (e.code.startsWith('Key') && e.code.length === 4) {
    keyToken = e.code.slice(3).toUpperCase();
  } else if (e.code.startsWith('Digit') && e.code.length === 6) {
    keyToken = e.code.slice(5);
  } else if (/^F\d{1,2}$/.test(e.code)) {
    keyToken = e.code;
  } else if (CODE_MAP[e.code]) {
    keyToken = CODE_MAP[e.code];
  } else if (e.key.length === 1 && /^[a-zA-Z0-9]$/.test(e.key)) {
    keyToken = e.key.toUpperCase();
  }

  if (!keyToken) return null;
  return [...mods, keyToken].join('+');
}

export function formatShortcutDisplay(binding: string, windows = isWindows): string {
  if (windows) return binding.replaceAll('CmdOrCtrl+', 'Ctrl+').replaceAll('Cmd+', 'Win+');
  return binding
    .replaceAll('CmdOrCtrl+', '⌘')
    .replaceAll('Cmd+', '⌘')
    .replaceAll('Ctrl+', '⌃')
    .replaceAll('Alt+', '⌥')
    .replaceAll('Shift+', '⇧');
}
