import { invoke } from '@tauri-apps/api/core';

export const isWindows = typeof navigator !== 'undefined' && /Windows NT/.test(navigator.userAgent);

export type WindowKind =
  | 'overlay'
  | 'pin'
  | 'beautify'
  | 'ocr'
  | 'library'
  | 'settings'
  | 'countdown';

const VALID_WINDOW_KINDS: ReadonlySet<WindowKind> = new Set([
  'overlay',
  'pin',
  'beautify',
  'ocr',
  'library',
  'settings',
  'countdown',
]);

export function resolveWindowKind(search: string): WindowKind {
  const params = new URLSearchParams(search);
  const raw = params.get('window');
  if (raw && VALID_WINDOW_KINDS.has(raw as WindowKind)) {
    return raw as WindowKind;
  }
  return 'settings';
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function invokeCommand<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  return invoke<T>(cmd, args);
}

export function formatBridgeError(err: unknown): string {
  if (typeof err === 'string') {
    return err;
  }
  if (err instanceof Error) {
    return err.message;
  }
  if (err && typeof err === 'object') {
    const record = err as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message;
    }
    if (typeof record.error === 'string' && record.error.trim()) {
      return record.error;
    }
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }
  return String(err ?? '未知错误');
}
