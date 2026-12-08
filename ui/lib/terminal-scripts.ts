import type { SessionKind } from './types';

export type ScriptTarget = 'ssh' | 'local' | 'both';

export interface TerminalScript {
  id: string;
  name: string;
  target: ScriptTarget;
  mode: 'run' | 'paste';
  shortcut: string;
  command: string;
}

export const SCRIPT_STORAGE_KEY = 'ezterm.terminalScripts';

const scriptShortcutPattern = /^(Ctrl\+)?(Alt\+)?(Shift\+)?(Meta\+)?([A-Z0-9]|F(?:[1-9]|1[0-2]))$/;
const reserved = new Set([
  'Ctrl+Shift+C', 'Ctrl+Shift+E', 'Ctrl+Shift+F', 'Ctrl+Shift+V', 'Ctrl+Shift+W',
  'Ctrl+Shift+I', 'Ctrl+Shift+J', 'Ctrl+Shift+R',
  'Meta+Shift+R', 'Meta+Shift+V', 'Meta+Shift+W', 'Alt+Meta+I',
]);

function isScriptShortcut(shortcut: string) {
  const parts = shortcut.split('+');
  return scriptShortcutPattern.test(shortcut) && parts.length >= 3
    && (!parts.includes('Ctrl') || !parts.includes('Alt'));
}

export function captureScriptShortcut(event: Pick<KeyboardEvent,
  'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'isComposing' | 'getModifierState'
>): string {
  if (event.isComposing || event.getModifierState('AltGraph')) return '';
  const { code } = event;
  const key = code.startsWith('Key') ? code.slice(3) : code.startsWith('Digit') ? code.slice(5) : code;
  const shortcut = [
    event.ctrlKey && 'Ctrl', event.altKey && 'Alt',
    event.shiftKey && 'Shift', event.metaKey && 'Meta', key,
  ].filter(Boolean).join('+');
  return isScriptShortcut(shortcut) ? shortcut : '';
}

export function scriptCommandError(command: string): string {
  if (!command.trim()) return 'Enter a command.';
  // Tabs are allowed for script indentation. Reject pasted terminal control codes.
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(command)) return 'Remove terminal control characters from the command.';
  return '';
}

export function shortcutFormatError(shortcut: string): string {
  if (!isScriptShortcut(shortcut)) return 'Ctrl+Shift+L처럼 보조 키 2개와 문자·숫자·기능 키를 누르세요.';
  return reserved.has(shortcut) ? 'eZTerm 또는 WebView의 기본 단축키와 겹칩니다.' : '';
}

export function scriptShortcutError(script: TerminalScript, scripts: TerminalScript[]): string {
  if (!script.shortcut) return '';
  if (reserved.has(script.shortcut)) return `${script.shortcut} is reserved by ezTerm or the webview.`;
  const match = scripts.find((entry) => entry.id !== script.id && entry.shortcut === script.shortcut);
  return match ? `${script.shortcut} is already assigned to ${match.name}.` : '';
}

export function supportsScriptTarget(target: ScriptTarget, kind: SessionKind): boolean {
  return target === 'both' || target === (kind === 'ssh' ? 'ssh' : 'local');
}

export function readScripts(raw: string | null): TerminalScript[] {
  try {
    const entries: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(entries)) return [];
    const scripts: TerminalScript[] = [];
    for (const entry of entries) {
      if (!entry || typeof entry.id !== 'string' || typeof entry.name !== 'string' || !entry.name.trim()
        || !['ssh', 'local', 'both'].includes(entry.target)
        || !['run', 'paste'].includes(entry.mode)
        || typeof entry.shortcut !== 'string' || typeof entry.command !== 'string'
        || scriptCommandError(entry.command) || scripts.some((script) => script.id === entry.id)) continue;
      const script: TerminalScript = entry;
      if (script.shortcut && (!isScriptShortcut(script.shortcut) || scriptShortcutError(script, scripts))) {
        scripts.push({ ...script, shortcut: '' });
      } else {
        scripts.push(script);
      }
    }
    return scripts;
  } catch {
    return [];
  }
}

export function scriptInput(script: TerminalScript, bracketedPaste: boolean): string {
  const error = scriptCommandError(script.command);
  if (error) throw new Error(error);
  const body = script.command.trimEnd().replace(/\r\n|\n/g, '\r');
  if (script.mode === 'paste' && !bracketedPaste && body.includes('\r')) {
    throw new Error('This shell cannot paste multiple lines without running them. Use a single line or choose Run immediately.');
  }
  if (!bracketedPaste && body.includes('\t')) {
    throw new Error('Replace tabs with spaces for this shell.');
  }
  const input = bracketedPaste ? `\x1b[200~${body}\x1b[201~` : body;
  return script.mode === 'run' ? `${input}\r` : input;
}

export const scriptTerminals = new Map<string, {
  selection: () => string;
  run: (script: TerminalScript, connectionId: number) => Promise<void>;
}>();
