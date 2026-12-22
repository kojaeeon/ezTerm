import { describe, expect, it } from 'vitest';
import { duplicateName } from './file-duplicate';
import { DEFAULT_LOCAL_FILES_SHORTCUT, localFilesShortcutProblem, PANEL_KEYMAP, matchingPanelShortcut, panelShortcutOwner, panelShortcutProblem } from './local-files-keymap';
import type { TerminalScript } from './terminal-scripts';

describe('local/SFTP file duplication', () => {
  it('keeps the extension and supports Unicode, dotfiles and extensionless names', () => {
    expect(duplicateName('한글.sql')).toBe('한글 - 복사본.sql');
    expect(duplicateName('data.tar.gz')).toBe('data.tar - 복사본.gz');
    expect(duplicateName('.env')).toBe('.env - 복사본');
    expect(duplicateName('README')).toBe('README - 복사본');
  });
});

describe('local file explorer keymap', () => {
  it('accepts a free binding or an explicitly disabled binding', () => {
    expect(localFilesShortcutProblem(DEFAULT_LOCAL_FILES_SHORTCUT, [])).toBe('');
    expect(localFilesShortcutProblem('', [])).toBe('');
  });
  it('detects terminal and script shortcuts without removing them', () => {
    const script: TerminalScript = {
      id: '1', name: 'show logs', target: 'local', mode: 'paste',
      command: 'tail logs', shortcut: DEFAULT_LOCAL_FILES_SHORTCUT,
    };
    expect(localFilesShortcutProblem(DEFAULT_LOCAL_FILES_SHORTCUT, [script])).toContain('스크립트');
    expect(localFilesShortcutProblem('Ctrl+Shift+E', [])).toContain('기본 단축키');
    expect(localFilesShortcutProblem('L', [])).not.toBe('');
    expect(script.shortcut).toBe(DEFAULT_LOCAL_FILES_SHORTCUT);
  });
});

describe('panel keymap', () => {
  const assignments = {
    'keymap.localFiles': DEFAULT_LOCAL_FILES_SHORTCUT,
    'keymap.aiChat': PANEL_KEYMAP['keymap.aiChat'].suggested,
    'keymap.scripts': PANEL_KEYMAP['keymap.scripts'].suggested,
  };
  it('preserves the old binding and leaves new panel keys opt-in', () => {
    expect(PANEL_KEYMAP['keymap.localFiles'].default).toBe('Ctrl+Shift+L');
    expect(PANEL_KEYMAP['keymap.aiChat'].default).toBe('');
    expect(PANEL_KEYMAP['keymap.scripts'].default).toBe('');
    for (const [key, shortcut] of Object.entries(assignments)) {
      expect(matchingPanelShortcut(shortcut, assignments, [])).toBe(key);
    }
    expect(matchingPanelShortcut('', assignments, [])).toBeUndefined();
  });
  it('rejects a reserved key, an existing panel key, or a registered script key', () => {
    expect(panelShortcutProblem('keymap.aiChat', 'Ctrl+Shift+E', assignments, [])).toContain('기본 단축키');
    expect(panelShortcutProblem('keymap.scripts', 'Ctrl+Shift+A', assignments, [])).toContain('AI Chat');
    expect(panelShortcutOwner('Ctrl+Shift+S', assignments)).toBe('keymap.scripts');
    const script: TerminalScript = { id: '2', mode: 'paste', target: 'local', name: 'test', command: 'echo hello', shortcut: 'Ctrl+Shift+S' };
    expect(panelShortcutProblem('keymap.scripts', script.shortcut, assignments, [script])).toContain('스크립트');
    expect(matchingPanelShortcut(script.shortcut, assignments, [script])).toBeUndefined();
  });
  it('suppresses ambiguous panel bindings and disables cleared keys', () => {
    const duplicate = { ...assignments, 'keymap.aiChat': assignments['keymap.scripts'] };
    expect(matchingPanelShortcut('Ctrl+Shift+S', duplicate, [])).toBeUndefined();
    expect(matchingPanelShortcut('Ctrl+Shift+A', { ...assignments, 'keymap.aiChat': '' }, [])).toBeUndefined();
  });
});
