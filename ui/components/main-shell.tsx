'use client';
import { useEffect, useRef, useState } from 'react';
import { HardDrive, MessageSquare, PanelLeftOpen } from 'lucide-react';
import { ScriptsMenu } from './scripts-menu';
import { PicoChatPane } from './pico-chat-pane';
import { ATTACH_EVENT, type ChatAttachment } from '@/lib/pico-chat';
import { LocalFilesPane } from './local-files-pane';
import { EzEdit } from './ezedit';
import { FileCompareContext, type CompareBaseline } from './file-compare-context';
import { matchingPanelShortcut, panelShortcutOwner, storedLocalScripts } from '@/lib/local-files-keymap';
import { captureScriptShortcut } from '@/lib/terminal-scripts';
import { api } from '@/lib/tauri';
import { useTabs } from '@/lib/tabs-store';
import { toast } from '@/lib/toast';
import { maybeAutoCheck, type UpdateInfo } from '@/lib/updater';
import { SessionsSidebar } from './sessions-sidebar';
import { TabsShell } from './tabs-shell';
import { StatusBar } from './status-bar';
import { ToastRegion } from './toast-region';
import { UpdateDialog } from './update-dialog';
import { SettingsDialog } from './settings-dialog';
import { ConfirmDialog } from './confirm-dialog';
import { getSetting, useSettings } from '@/lib/settings';
import { useTheme } from '@/lib/theme';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ResizeHandle } from './resize-handle';
import { FORWARDS_PANE_W, TERMINAL_MIN_W } from '@/lib/layout';

/** Space the sidebar must leave free: a usable terminal plus whichever
 *  side panes the active tab has docked. Read at drag start. */
function sidebarReserve(): number {
  const s = useTabs.getState();
  const active = s.tabs.find((t) => t.tabId === s.activeId);
  return TERMINAL_MIN_W
    + (active?.sftpOpen ? s.sftpPaneWidth : 0)
    + (active?.forwardsOpen ? FORWARDS_PANE_W : 0);
}

const SIDEBAR_WIDTH_KEY = 'ezterm.sidebarWidth';
const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 520;
const SIDEBAR_DEFAULT = 240;

export function MainShell({ onLock }: { onLock: () => void }) {
  const [localFilesOpen, setLocalFilesOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatAttachment, setChatAttachment] = useState<ChatAttachment | null>(null);
  useEffect(() => {
    const attach = (event: Event) => {
      setChatAttachment((event as CustomEvent<ChatAttachment>).detail);
      setChatOpen(true);
    };
    window.addEventListener(ATTACH_EVENT, attach);
    return () => window.removeEventListener(ATTACH_EVENT, attach);
  }, []);
  const [localEditPath, setLocalEditPath] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<CompareBaseline | null>(null);
  const localFilesToggle = useRef<HTMLButtonElement>(null);
  const chatToggle = useRef<HTMLButtonElement>(null);
  const localFilesShortcut = useSettings((s) => s.settings['keymap.localFiles']);
  const chatShortcut = useSettings((s) => s.settings['keymap.aiChat']);

  function openLocalEditor(path: string) {
    if (localEditPath) {
      toast.info('로컬 ezedit', '현재 파일을 :wq 또는 :q 로 닫은 뒤 다른 파일을 열어주세요.');
      return;
    }
    setLocalEditPath(path);
  }
  const collapsed  = useTabs((s) => s.sidebarCollapsed);
  const toggle     = useTabs((s) => s.toggleSidebar);

  // Persist sidebar width across sessions. We hydrate via the lazy
  // useState initialiser so the first render already shows the correct
  // width (avoids a one-frame jump and satisfies
  // react-hooks/set-state-in-effect). SSR-safe: `window` check for the
  // initial render when localStorage is absent.
  const [width, setWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return SIDEBAR_DEFAULT;
    const stored = Number(window.localStorage.getItem(SIDEBAR_WIDTH_KEY));
    if (Number.isFinite(stored) && stored >= SIDEBAR_MIN && stored <= SIDEBAR_MAX) {
      return stored;
    }
    return SIDEBAR_DEFAULT;
  });
  const persistWidth = (w: number) => {
    try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(w)); } catch { /* disabled */ }
  };

  // Block ALL in-page native drag initiation. WebKitGTK's HTML5 drag can
  // take the pointer grab and never release it, hard-freezing the app on
  // Linux (#109) — and anchors and selected text are natively draggable
  // even with no `draggable` attribute anywhere. The app has no legitimate
  // in-page drag sources (tab/tree reordering uses pointer events, see
  // lib/pointer-drag.ts), and OS file drops into the SFTP pane are
  // unaffected: external drags never fire an in-page `dragstart`.
  useEffect(() => {
    const block = (e: DragEvent) => e.preventDefault();
    window.addEventListener('dragstart', block);
    return () => window.removeEventListener('dragstart', block);
  }, []);

  // Auto-update check — cadence-gated (30d default) so we don't hit the
  // GitHub Releases endpoint on every unlock. If an update is waiting,
  // surface a prompt via UpdateDialog; the user can always dismiss and
  // install later from the sidebar menu.
  const [autoUpdate, setAutoUpdate] = useState<UpdateInfo | null>(null);
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const autoUpdateChecked = useRef(false);
  useEffect(() => {
    if (autoUpdateChecked.current) return;
    autoUpdateChecked.current = true;
    (async () => {
      // Settings first: the auto-check honours `updates.*`, and every
      // other consumer (session defaults, OSC 52 switch, …) reads the
      // store non-reactively.
      await useSettings.getState().hydrate();
      const u = await maybeAutoCheck();
      if (u) {
        setAutoUpdate(u);
        setUpdateDialogOpen(true);
      }
    })();
  }, []);

  // WSL autodetect — runs on every unlock. The Rust command is idempotent
  // per-distro (only adds distros not already present as a session in the
  // WSL folder) and consolidates any stray duplicate folders into one, so
  // re-running is safe. The useRef guard blocks React 18 strict-mode's
  // double-mount from racing into two concurrent calls during dev.
  const autodetectRan = useRef(false);
  useEffect(() => {
    if (autodetectRan.current) return;
    autodetectRan.current = true;
    let cancelled = false;
    api.wslAutodetectSeed()
      .then((n) => {
        if (cancelled) return;
        if (n > 0) {
          toast.success('WSL detected', `Added ${n} session${n === 1 ? '' : 's'} to the WSL folder.`);
        } else {
          // Distinguish "ran and found nothing" from "errored silently" —
          // makes diagnosis possible when a user expects detection but
          // doesn't see the folder appear.
          toast.info('WSL autodetect', 'No distros detected (or all already present).');
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        toast.danger('WSL autodetect failed', String((e as { message?: string })?.message ?? e));
      });
    return () => { cancelled = true; };
  }, []);

  // Local Shells autodetect — runs on every platform. On Unix it seeds
  // entries from /etc/shells; on Windows it seeds cmd, powershell, and
  // pwsh-if-installed alongside the existing WSL folder. Same idempotent
  // semantics as the WSL flow above.
  const localShellsAutodetectRan = useRef(false);
  useEffect(() => {
    if (localShellsAutodetectRan.current) return;
    localShellsAutodetectRan.current = true;
    let cancelled = false;
    api.localShellsAutodetectSeed()
      .then((n) => {
        if (cancelled) return;
        if (n > 0) {
          toast.success(
            'Local shells detected',
            `Added ${n} session${n === 1 ? '' : 's'} to the Local Shells folder.`,
          );
        } else {
          toast.info(
            'Local shells autodetect',
            'No new shells detected (or all already present).',
          );
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        toast.danger(
          'Local shells autodetect failed',
          String((e as { message?: string })?.message ?? e),
        );
      });
    return () => { cancelled = true; };
  }, []);

  // Settings panel (sidebar menu / status-bar gear both open it).
  const settingsOpen = useSettings((s) => s.panelOpen);
  const closeSettings = useSettings((s) => s.closePanel);
  // Theme store is seeded from the <html> class applied before unlock;
  // keep it in sync in case the class changed (e.g. unlock screen toggle).
  useEffect(() => {
    const cls = document.documentElement.classList.contains('light') ? 'light' : 'dark';
    if (useTheme.getState().theme !== cls) useTheme.setState({ theme: cls });
  }, []);

  // Idle auto-lock (#5): any input anywhere in the window resets the
  // clock; a 15 s ticker locks once the configured silence has elapsed.
  // Webview-side on purpose — "idle" means the user walked away, which
  // only the UI can observe; the backend lock is the same one the
  // status-bar button calls.
  const idleMinutes = useSettings((s) => s.settings['security.idleLockMinutes']);
  useEffect(() => {
    if (idleMinutes <= 0) return;
    let last = Date.now();
    const bump = () => { last = Date.now(); };
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
    for (const ev of events) window.addEventListener(ev, bump, { capture: true, passive: true });
    const tick = window.setInterval(() => {
      if (Date.now() - last >= idleMinutes * 60_000) onLock();
    }, 15_000);
    return () => {
      for (const ev of events) window.removeEventListener(ev, bump, { capture: true });
      window.clearInterval(tick);
    };
  }, [idleMinutes, onLock]);

  // Confirm on quit while tabs are connected. Tauri fires close-requested
  // for the title-bar X and Alt+F4; preventing it keeps the window, and
  // the confirm's Quit calls destroy() which bypasses this hook.
  const [exitConfirm, setExitConfirm] = useState(false);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    getCurrentWindow().onCloseRequested((e) => {
      const live = useTabs.getState().tabs.some((t) => t.status === 'connected');
      if (live && getSetting('sessions.confirmExit')) {
        e.preventDefault();
        setExitConfirm(true);
      }
    }).then((u) => { if (disposed) u(); else unlisten = u; }).catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    function onPanelKey(event: KeyboardEvent) {
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"], dialog[open]')) return;
      const shortcut = captureScriptShortcut(event);
      const settings = useSettings.getState().settings;
      const owner = panelShortcutOwner(shortcut, settings);
      if (owner !== 'keymap.localFiles' && owner !== 'keymap.aiChat') return;
      const key = matchingPanelShortcut(shortcut, settings, storedLocalScripts());
      if (key !== 'keymap.localFiles' && key !== 'keymap.aiChat') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (key === 'keymap.localFiles') {
        if (event.target instanceof HTMLElement
          && event.target.closest('[aria-label="Local file explorer"]')) localFilesToggle.current?.focus();
        setLocalFilesOpen((open) => !open);
      } else {
        if (event.target instanceof HTMLElement
          && event.target.closest('[aria-label="AI Chat"]')) chatToggle.current?.focus();
        setChatOpen((open) => !open);
      }
    }
    window.addEventListener('keydown', onPanelKey, true);
    return () => window.removeEventListener('keydown', onPanelKey, true);
  }, []);

  // Global Ctrl+B toggles the sidebar.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggle();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  // Global Ctrl+Shift+W cycles view modes.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        useTabs.getState().cycleViewMode();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="h-full grid grid-rows-[1fr_auto] bg-bg text-fg">
      <div className="flex min-h-0">
        {collapsed ? (
          <button
            type="button"
            onClick={toggle}
            aria-label="Show sessions sidebar"
            title="Show sessions (Ctrl+B)"
            className="w-6 shrink-0 border-r border-border bg-surface flex items-center justify-center text-muted hover:text-fg hover:bg-surface2 focus-ring"
          >
            <PanelLeftOpen size={14} />
          </button>
        ) : (
          <aside
            className="shrink-0 border-r border-border bg-surface min-h-0 flex flex-col relative"
            style={{ width }}
            aria-label="Sessions sidebar"
          >
            <SessionsSidebar />
            <ResizeHandle
              width={width}
              min={SIDEBAR_MIN}
              max={SIDEBAR_MAX}
              defaultWidth={SIDEBAR_DEFAULT}
              onChange={setWidth}
              onChangeEnd={persistWidth}
              reserve={sidebarReserve}
              label="Resize sidebar"
            />
          </aside>
        )}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          <div className="h-8 px-2 border-b border-border bg-surface flex items-center shrink-0">
            <button type="button" ref={localFilesToggle} aria-pressed={localFilesOpen} onClick={() => setLocalFilesOpen((open) => !open)} className="flex items-center gap-1.5 px-2 py-1 rounded text-xs hover:bg-surface2 focus-ring" title={`Show or hide local file explorer${localFilesShortcut ? ` (${localFilesShortcut})` : ""}`}>
              <HardDrive size={13} />Local files
            </button>
            <ScriptsMenu />
            <button type="button" ref={chatToggle} aria-pressed={chatOpen} onClick={() => setChatOpen(value => !value)}
              className="order-last ml-auto flex shrink-0 items-center gap-1.5 rounded px-2 py-1 text-xs hover:bg-surface2 focus-ring"
              title={`PicoLink AI Chat${chatShortcut ? ` (${chatShortcut})` : ""}`}><MessageSquare size={13} /> AI Chat</button>
            {baseline && <div className="min-w-0 flex items-center gap-1 ml-2 text-xs" aria-label="비교 기준 파일">
              <span className="truncate rounded bg-accent/10 px-1.5 py-1 text-accent" title={baseline.path}>비교 기준 · {baseline.name}</span>
              <button type="button" className="shrink-0 rounded px-1.5 py-1 text-muted hover:bg-surface2 focus-ring"
                onClick={() => setBaseline(null)} aria-label="비교 기준 지우기">×</button>
            </div>}
          </div>
          <div className="flex flex-1 min-w-0 min-h-0">
            {localFilesOpen && <LocalFilesPane onClose={() => setLocalFilesOpen(false)} onEdit={openLocalEditor} compareBaseline={baseline?.path} onCompareBaseline={setBaseline} />}
            <div className={localEditPath ? "relative isolate flex-1 min-w-0 min-h-0" : "flex-1 min-w-0 min-h-0"}>
              <div className={localEditPath ? 'invisible h-full' : 'h-full'} inert={localEditPath !== null}>
                <FileCompareContext.Provider value={{ baseline, openLocalEditor }}>
                  <TabsShell />
                </FileCompareContext.Provider>
              </div>
              {localEditPath && (
                <EzEdit key={localEditPath} connectionId={null} localCwd={null}
                  initialPath={localEditPath} visible onClose={() => {
                    setLocalEditPath(null);
                    localFilesToggle.current?.focus();
                  }} />
              )}
            </div>
            <PicoChatPane visible={chatOpen} attachment={chatAttachment} close={() => setChatOpen(false)}
              clearAttachment={expected => setChatAttachment(current => !expected || expected === current ? null : current)} />
          </div>
        </div>
      </div>
      <StatusBar onLock={onLock} onOpenUpdater={() => setUpdateDialogOpen(true)} />
      <ToastRegion />
      {settingsOpen && <SettingsDialog onClose={closeSettings} />}
      {exitConfirm && (
        <ConfirmDialog
          kind="danger"
          title="Quit ezTerm?"
          body="Connected sessions will be closed."
          confirmText="Quit"
          onCancel={() => setExitConfirm(false)}
          onConfirm={() => { getCurrentWindow().destroy().catch(() => setExitConfirm(false)); }}
        />
      )}
      {updateDialogOpen && (
        <UpdateDialog
          initialUpdate={autoUpdate}
          onClose={() => { setUpdateDialogOpen(false); setAutoUpdate(null); }}
        />
      )}
    </div>
  );
}
