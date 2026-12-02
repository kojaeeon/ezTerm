import { describe, expect, it } from 'vitest';
import {
  captureScriptShortcut, readScripts, scriptInput, scriptShortcutError, supportsScriptTarget, type TerminalScript,
} from './terminal-scripts';

const script: TerminalScript = {
  id: 'logs', name: 'Logs', target: 'both', mode: 'paste',
  shortcut: 'Ctrl+Shift+L', command: 'echo first\r\necho second\n',
};

describe('terminal scripts', () => {
  it('pastes multiple lines as one editable block and submits it only in run mode', () => {
    expect(scriptInput(script, true)).toBe('\x1b[200~echo first\recho second\x1b[201~');
    expect(scriptInput({ ...script, mode: 'run' }, true)).toBe('\x1b[200~echo first\recho second\x1b[201~\r');
  });

  it('avoids submitting a command when paste-only cannot handle multiline text', () => {
    expect(() => scriptInput(script, false)).toThrow('cannot paste multiple lines');
    expect(scriptInput({ ...script, command: 'dir\r\n' }, false)).toBe('dir');
    expect(scriptInput({ ...script, mode: 'run' }, false)).toBe('echo first\recho second\r');
  });

  it('rejects pasted terminal escape codes and raw tab-completion input', () => {
    expect(() => scriptInput({ ...script, command: 'echo hi\x1b[201~' }, true)).toThrow('control characters');
    expect(() => scriptInput({ ...script, command: 'echo\thi' }, false)).toThrow('Replace tabs');
  });

  it('allows only matching tabs and treats WSL as local', () => {
    expect(supportsScriptTarget('local', 'wsl')).toBe(true);
    expect(supportsScriptTarget('ssh', 'local')).toBe(false);
    expect(supportsScriptTarget('both', 'ssh')).toBe(true);
  });

  it('recognizes the same physical shortcut with IME idle and keeps AltGr available', () => {
    const event = {
      code: 'KeyL', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false,
      isComposing: false, getModifierState: () => false,
    };
    expect(captureScriptShortcut(event)).toBe('Ctrl+Shift+L');
    expect(captureScriptShortcut({ ...event, isComposing: true })).toBe('');
    expect(captureScriptShortcut({ ...event, getModifierState: () => true })).toBe('');
    expect(captureScriptShortcut({ ...event, shiftKey: false })).toBe('');
  });

  it('keeps entries but clears reserved and conflicting shortcuts on reload', () => {
    const duplicate = { ...script, id: 'other', name: 'Other' };
    const reserved = { ...script, id: 'copy', shortcut: 'Ctrl+Shift+C' };
    expect(scriptShortcutError(duplicate, [script])).toContain('already assigned');
    expect(scriptShortcutError(reserved, [])).toContain('reserved');
    expect(readScripts(JSON.stringify([script, duplicate, reserved, null]))).toEqual([
      script, { ...duplicate, shortcut: '' }, { ...reserved, shortcut: '' },
    ]);
    expect(readScripts('{corrupt')).toEqual([]);
  });
});
