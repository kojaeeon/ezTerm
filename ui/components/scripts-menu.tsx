'use client';

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ChevronDown, ScrollText } from 'lucide-react';
import { useTabs, type Tab } from '@/lib/tabs-store';
import { toast } from '@/lib/toast';
import { useSettings } from '@/lib/settings';
import { matchingPanelShortcut, PANEL_KEYMAP, panelShortcutOwner } from '@/lib/local-files-keymap';
import { errMessage } from '@/lib/tauri';
import {
  SCRIPT_STORAGE_KEY, captureScriptShortcut, readScripts, scriptCommandError, scriptShortcutError,
  scriptTerminals, supportsScriptTarget, type TerminalScript,
} from '@/lib/terminal-scripts';
import { ContextMenu } from './context-menu';

function terminalSelection(tab: Tab | undefined) {
  return tab ? scriptTerminals.get(tab.tabId)?.selection() ?? '' : '';
}

const targetLabels = { ssh: 'SSH', local: 'Local shell', both: 'Both' } as const;
const button = 'px-3 py-1.5 rounded border border-border hover:bg-surface2 focus-ring disabled:opacity-40';
const choice = 'block rounded border border-border px-3 py-1.5 hover:bg-surface2 peer-checked:bg-accent peer-checked:text-white peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent';
const field = 'rounded border border-border bg-bg px-2.5 py-1.5 text-fg focus-ring';

function available(script: TerminalScript, tab: Tab | undefined, minimized: ReadonlySet<string>) {
  return tab?.status === 'connected' && tab.connectionId !== null
    && !minimized.has(tab.tabId) && supportsScriptTarget(script.target, tab.session.session_kind);
}

async function runInActiveTab(script: TerminalScript) {
  const { activeId, tabs, minimized } = useTabs.getState();
  const tab = tabs.find((entry) => entry.tabId === activeId);
  if (!tab || tab.connectionId === null || !available(script, tab, minimized)) {
    throw new Error('Select a connected tab that matches the script target.');
  }
  const terminal = scriptTerminals.get(tab.tabId);
  if (!terminal) throw new Error('The terminal is still opening.');
  await terminal.run(script, tab.connectionId);
}

function runFromMenu(script: TerminalScript) {
  void runInActiveTab(script).catch((error: unknown) => toast.danger(script.name, errMessage(error)));
}

function newScript(): TerminalScript {
  return { id: crypto.randomUUID(), name: '', target: 'both', mode: 'paste', shortcut: '', command: '' };
}

export function ScriptsMenu() {
  const [scripts, setScripts] = useState(() => {
    try {
      return typeof window === 'undefined' ? [] : readScripts(localStorage.getItem(SCRIPT_STORAGE_KEY));
    } catch {
      return [];
    }
  });
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [selection, setSelection] = useState('');
  const menuButton = useRef<HTMLButtonElement>(null);
  const menuShortcut = useSettings((s) => s.settings['keymap.scripts']);
  const [dialog, setDialog] = useState<'manage' | TerminalScript | null>(null);
  const tab = useTabs((state) => state.tabs.find((entry) => entry.tabId === state.activeId));
  const minimized = useTabs((state) => state.minimized);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const dialogOpen = dialog !== null;

  useEffect(() => {
    const modal = dialogRef.current;
    if (!dialogOpen || !modal) return;
    modal.showModal();
    return () => modal.close();
  }, [dialogOpen]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (dialogOpen || event.defaultPrevented || !document.hasFocus()
        || document.querySelector('[aria-modal="true"], dialog[open]')) return;
      const shortcut = captureScriptShortcut(event);
      if (!shortcut) return;
      const settings = useSettings.getState().settings;
      if (matchingPanelShortcut(shortcut, settings, scripts) === 'keymap.scripts') {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && menuButton.current) {
          if (menu) setMenu(null);
          else {
            const { activeId, tabs } = useTabs.getState();
            setSelection(terminalSelection(tabs.find((entry) => entry.tabId === activeId)));
            const rect = menuButton.current.getBoundingClientRect();
            setMenu({ x: rect.left, y: rect.bottom + 3 });
          }
          menuButton.current.focus();
        }
        return;
      }
      // A panel/script collision must never send a terminal command.
      if (panelShortcutOwner(shortcut, settings)) return;
      const target = event.target;
      if (target instanceof HTMLElement && !target.classList.contains('xterm-helper-textarea')
          && (target.isContentEditable || target.closest('input, textarea, select'))) return;
      const script = scripts.find((entry) => entry.shortcut === shortcut);
      if (!script) return;
      const { activeId, tabs, minimized } = useTabs.getState();
      if (!available(script, tabs.find((entry) => entry.tabId === activeId), minimized)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) runFromMenu(script);
    }
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [dialogOpen, scripts, menu]);

  function save(next: TerminalScript[]) {
    localStorage.setItem(SCRIPT_STORAGE_KEY, JSON.stringify(next));
    setScripts(next);
  }

  return (
    <>
      <button
        type="button"
        ref={menuButton}
        title={menuShortcut ? "Scripts (" + menuShortcut + ")" : "Scripts"}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onMouseDown={(event) => { if (menu) event.stopPropagation(); }}
        onClick={(event) => {
          if (menu) return setMenu(null);
          setSelection(terminalSelection(tab));
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu({ x: rect.left, y: rect.bottom + 3 });
        }}
        className="flex items-center gap-1.5 rounded px-2 py-1 text-xs hover:bg-surface2 focus-ring"
      >
        <ScrollText size={13} />Scripts<ChevronDown size={12} />
      </button>
      {menu && (
        <ContextMenu {...menu} maxHeight={window.innerHeight - menu.y - 8} onClose={() => setMenu(null)}
          items={[
            { label: 'New script…', onClick: () => setDialog(newScript()) },
            { label: 'Manage scripts…', onClick: () => setDialog('manage') },
            ...(scripts.length ? [{ separator: true }] : []),
            ...scripts.map((script) => ({
              label: script.name,
              shortcut: script.shortcut,
              disabled: !available(script, tab, minimized),
              onClick: () => runFromMenu(script),
            })),
          ]}
        />
      )}
      {dialogOpen && (
        <dialog
          ref={dialogRef}
          aria-labelledby="script-dialog-title"
          onCancel={(event) => { event.preventDefault(); setDialog(null); }}
          className={`fixed inset-0 m-auto max-h-[90vh] overflow-auto rounded-lg border border-border bg-surface p-5 text-sm text-fg shadow-menu backdrop:bg-black/45 ${dialog === 'manage' ? 'w-[min(40rem,calc(100vw-2rem))]' : 'w-[min(52rem,calc(100vw-2rem))]'}`}
        >
          {dialog === 'manage' ? (
            <ManageScripts scripts={scripts} onEdit={setDialog} onClose={() => setDialog(null)}
              onDelete={(id) => save(scripts.filter((entry) => entry.id !== id))} />
          ) : dialog && (
            <ScriptEditor initial={dialog} scripts={scripts}
              canRun={(script) => available(script, tab, minimized)}
              selection={selection}
              onClose={() => setDialog(null)}
              onSave={(script) => {
                save(scripts.some((entry) => entry.id === script.id)
                  ? scripts.map((entry) => entry.id === script.id ? script : entry)
                  : [...scripts, script]);
                setDialog(null);
              }}
            />
          )}
        </dialog>
      )}
    </>
  );
}

function ScriptEditor({ initial, scripts, canRun, selection, onSave, onClose }: {
  initial: TerminalScript;
  scripts: TerminalScript[];
  canRun: (script: TerminalScript) => boolean;
  selection: string;
  onSave: (script: TerminalScript) => void;
  onClose: () => void;
}) {
  const [script, setScript] = useState(initial);
  const [capturing, setCapturing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const panelSettings = useSettings((s) => s.settings);
  const panelOwner = panelShortcutOwner(script.shortcut, panelSettings);
  const shortcutError = scriptShortcutError(script, scripts)
    || (panelOwner
      ? PANEL_KEYMAP[panelOwner].label + '에서 사용 중인 키입니다. Settings → 키맵에서 변경하세요.' : '');
  const commandError = scriptCommandError(script.command);

  function capture(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (!capturing || event.key === 'Tab') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      setCapturing(false);
      setMessage('');
      return;
    }
    if (event.repeat || ['Control', 'Alt', 'Shift', 'Meta'].includes(event.key)) return;
    const shortcut = captureScriptShortcut(event.nativeEvent);
    if (!shortcut) {
      setMessage('Use a key such as Ctrl+Shift+L. Choose two modifiers and a letter, number or function key.');
      return;
    }
    setScript({ ...script, shortcut });
    setCapturing(false);
    setMessage('');
  }

  async function test() {
    setBusy(true);
    try {
      await runInActiveTab(script);
      setMessage(script.mode === 'run' ? 'Command sent to the active terminal.' : 'Command pasted into the active terminal.');
    } catch (error) {
      setMessage(errMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      if (!script.name.trim() || commandError || shortcutError || capturing || busy) return;
      try { onSave({ ...script, name: script.name.trim() }); }
      catch { setMessage('Could not save scripts to local storage.'); }
    }}>
      <h2 id="script-dialog-title" className="text-lg font-semibold">{initial.name ? 'Edit script' : 'New script'}</h2>
      <label className="grid gap-1.5">
        Name
        <input autoFocus required maxLength={100} className={field} value={script.name}
          onChange={(event) => setScript({ ...script, name: event.target.value })} />
      </label>
      <fieldset>
        <legend className="mb-1.5">Target</legend>
        <div className="flex flex-wrap gap-1.5">
          {(['ssh', 'local', 'both'] as const).map((target) => (
            <label key={target} className="cursor-pointer">
              <input type="radio" name="script-target" className="peer sr-only" checked={script.target === target}
                onChange={() => setScript({ ...script, target })} />
              <span className={choice}>{targetLabels[target]}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-1.5">Mode</legend>
        <div className="flex flex-wrap gap-1.5">
          {(['run', 'paste'] as const).map((mode) => (
            <label key={mode} className="cursor-pointer">
              <input type="radio" name="script-mode" className="peer sr-only" checked={script.mode === mode}
                onChange={() => setScript({ ...script, mode })} />
              <span className={choice}>{mode === 'run' ? 'Run immediately' : 'Paste only'}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-1.5">
        <span>Shortcut</span>
        <div className="flex flex-wrap items-center gap-2">
          <kbd className="min-w-28 rounded border border-border bg-bg px-2.5 py-1.5">{script.shortcut || 'Unassigned'}</kbd>
          <button type="button" className={button} aria-pressed={capturing}
            onBlur={() => setCapturing(false)}
            onClick={() => { setCapturing(!capturing); setMessage(''); }}
            onKeyDown={capture}>{capturing ? 'Press a shortcut…' : 'Capture keys'}</button>
          {script.shortcut && (
            <button type="button" className={button} onClick={() => {
              setScript({ ...script, shortcut: '' });
              setCapturing(false);
              setMessage('');
            }}>Clear</button>
          )}
        </div>
        {shortcutError && <span role="alert" className="text-danger">{shortcutError}</span>}
      </div>
      <div className="grid gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="script-command">Command</label>
          <button type="button" className={button} onClick={() => {
            if (!selection) return setMessage('Select a command in the terminal first.');
            setScript({ ...script, command: selection });
            setMessage('');
          }}>Use terminal selection</button>
        </div>
        <textarea id="script-command" required rows={10} spellCheck={false}
          className={`${field} min-h-24 max-h-[65vh] w-full resize-y overflow-auto font-mono`}
          value={script.command} onChange={(event) => setScript({ ...script, command: event.target.value })} />
        {script.command.trim() && commandError && <span role="alert" className="text-danger">{commandError}</span>}
      </div>
      <p className="text-xs text-muted">Use a shell prompt with an empty input line. Commands follow the active shell’s syntax.</p>
      {message && <p role="status" className="text-sm">{message}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy || !!commandError || !canRun(script)} onClick={() => void test()}>
          Test in active tab
        </button>
        <button type="button" className={`${button} ml-auto`} onClick={onClose}>Cancel</button>
        <button type="submit" className={`${button} bg-accent text-white hover:opacity-90`}
          disabled={busy || capturing || !script.name.trim() || !!commandError || !!shortcutError}>Save</button>
      </div>
    </form>
  );
}

function ManageScripts({ scripts, onEdit, onClose, onDelete }: {
  scripts: TerminalScript[];
  onEdit: (script: TerminalScript) => void;
  onClose: () => void;
  onDelete: (id: string) => void;
}) {
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState('');

  return (
    <div className="space-y-4">
      <h2 id="script-dialog-title" className="text-lg font-semibold">Manage scripts</h2>
      {scripts.length === 0 && <p className="text-muted">No saved scripts.</p>}
      <ul className="divide-y divide-border">
        {scripts.map((script) => (
          <li key={script.id} className="flex flex-wrap items-center gap-2 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{script.name}</div>
              <div className="text-xs text-muted">{targetLabels[script.target]}{script.shortcut && ` · ${script.shortcut}`}</div>
            </div>
            <button type="button" className={button} onClick={() => onEdit(script)}>Edit</button>
            <button type="button" className={`${button} text-danger`} onClick={() => {
              if (deleting !== script.id) {
                setDeleting(script.id);
                setError('');
                return;
              }
              try { onDelete(script.id); setDeleting(null); }
              catch { setError('Could not save scripts to local storage.'); }
            }}>{deleting === script.id ? 'Confirm delete' : 'Delete'}</button>
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={button} onClick={() => onEdit(newScript())}>New script</button>
        <button type="button" className={button} onClick={onClose}>Close</button>
      </div>
    </div>
  );
}
