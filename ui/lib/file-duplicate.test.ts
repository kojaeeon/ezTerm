import { describe, expect, it } from 'vitest';
import { duplicateName } from './file-duplicate';
import { DEFAULT_LOCAL_FILES_SHORTCUT, localFilesShortcutProblem } from './local-files-keymap';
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
