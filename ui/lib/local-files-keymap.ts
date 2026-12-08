import { readScripts, SCRIPT_STORAGE_KEY, shortcutFormatError, type TerminalScript } from './terminal-scripts';

export const DEFAULT_LOCAL_FILES_SHORTCUT = 'Ctrl+Shift+L';

export function localFilesShortcutProblem(shortcut: string, scripts: TerminalScript[]): string {
  if (!shortcut) return '';
  return shortcutFormatError(shortcut)
    || (scripts.find((script) => script.shortcut === shortcut)?.name
      ? '이 키는 스크립트에서 사용 중입니다. 다른 조합을 선택하세요.'
      : '');
}

export function storedLocalScripts(): TerminalScript[] {
  try { return readScripts(localStorage.getItem(SCRIPT_STORAGE_KEY)); }
  catch { return []; }
}
