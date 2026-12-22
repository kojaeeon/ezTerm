import { readScripts, SCRIPT_STORAGE_KEY, shortcutFormatError, type TerminalScript } from './terminal-scripts';

export const DEFAULT_LOCAL_FILES_SHORTCUT = 'Ctrl+Shift+L';

export const PANEL_KEYMAP = {
  'keymap.localFiles': { label: '로컬 파일 창', default: DEFAULT_LOCAL_FILES_SHORTCUT, suggested: DEFAULT_LOCAL_FILES_SHORTCUT },
  'keymap.aiChat': { label: 'AI Chat', default: '', suggested: 'Ctrl+Shift+A' },
  'keymap.scripts': { label: 'Scripts 메뉴', default: '', suggested: 'Ctrl+Shift+S' },
} as const;
export type PanelKey = keyof typeof PANEL_KEYMAP;
export const PANEL_KEYS = Object.keys(PANEL_KEYMAP) as PanelKey[];
export type PanelShortcuts = Record<PanelKey, string>;

export function panelShortcutOwner(shortcut: string, assignments: PanelShortcuts, except?: PanelKey): PanelKey | undefined {
  if (!shortcut) return undefined;
  return PANEL_KEYS.find((key) => key !== except && assignments[key] === shortcut);
}

export function panelShortcutProblem(key: PanelKey, shortcut: string, assignments: PanelShortcuts, scripts: TerminalScript[]): string {
  const problem = localFilesShortcutProblem(shortcut, scripts);
  if (problem) return problem;
  const owner = panelShortcutOwner(shortcut, assignments, key);
  return owner ? PANEL_KEYMAP[owner].label + '에서 사용 중인 키입니다.' : '';
}

export function matchingPanelShortcut(shortcut: string, assignments: PanelShortcuts, scripts: TerminalScript[]): PanelKey | undefined {
  const key = panelShortcutOwner(shortcut, assignments);
  return key && !panelShortcutProblem(key, shortcut, assignments, scripts) ? key : undefined;
}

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
