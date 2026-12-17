'use client';
import { FILE_MODIFIED_COL_W, remoteFileModified } from '@/lib/file-date';
import { DEFAULT_FILE_SORT, nextFileSort, sortFileEntries, type FileSortColumn } from '@/lib/file-sort';
import { FileSortButton } from './file-sort-button';
import { useFileListNow } from './file-list-text';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { ArrowUp, Inbox, Loader2, RefreshCw, Upload, UploadCloud } from 'lucide-react';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import { api, errMessage } from '@/lib/tauri';
import type { SftpEntry } from '@/lib/types';
import {
  canDownload, canOpen, deleteAction, deleteConfirmBody, displayTarget, isSafeLocalName,
} from '@/lib/sftp-entry';
import {
  useTabs, type Tab, type SftpColumns,
  SFTP_PANE_MIN, SFTP_PANE_MAX, SFTP_PANE_DEFAULT,
  SFTP_COL_MIN, SFTP_COL_MAX, SFTP_COL_DEFAULT, SFTP_MODE_COL_W,
} from '@/lib/tabs-store';
import { toast } from '@/lib/toast';
import { beginPointerDrag } from '@/lib/pointer-drag';
import { PANE_FILE_DROP, dispatchPaneFileDrop, joinLocalChild, type PaneFileDrop } from '@/lib/pane-file-drag';
import { ContextMenu, type MenuItem } from './context-menu';
import { SftpBreadcrumb } from './sftp-breadcrumb';
import { SftpFavorites } from './sftp-favorites';
import { SftpFileRow } from './sftp-file-row';
import { TransferStatus, type TrackedTransfer } from './transfer-status';
import { ConfirmDialog } from './confirm-dialog';
import { PromptDialog } from './prompt-dialog';
import { duplicateName } from '@/lib/file-duplicate';
import { EmptyState } from './empty-state';
import { ResizeHandle } from './resize-handle';
import { FORWARDS_PANE_W, TERMINAL_MIN_W } from '@/lib/layout';

/** Hard upper bound on per-file streaming upload. SFTP itself has no
 *  meaningful limit; this is purely a "you probably meant to use a
 *  different tool" guardrail against runaway drops. Tune freely. */
const UPLOAD_CAP_BYTES = 16 * 1024 * 1024 * 1024; // 16 GB

/** Chunk size for streaming uploads. 1 MB amortises Tauri IPC cost
 *  without blowing webview memory (we hold at most CHANNEL_DEPTH ≈ 4
 *  chunks per upload from the backend's bounded mpsc, plus whatever
 *  the JS side is staging — keep this modest). */
const UPLOAD_CHUNK_BYTES = 1 * 1024 * 1024;

/** Tracks an in-progress directory upload (one job per dropped tree).
 *  Files inside the tree still surface as individual transfers via the
 *  existing TransferStatus strip; this job tracks the parent walk so
 *  the user sees "uploading directory X (12/87 files)" while we mkdir
 *  and enqueue each leaf. */
interface DirJob {
  id: number;
  rootName: string;
  total: number;
  done: number;
  failed: number;
  finished: boolean;
}

/** Per-file progress for streaming uploads (phase A3). The frontend
 *  drives the progress here directly — the backend doesn't emit
 *  `sftp:transfer:{id}` events for the streaming path; chunks ack on
 *  success and each ack advances `sent`. Distinguished from the
 *  legacy `TrackedTransfer` model that wraps Rust-emitted progress. */
interface StreamingUpload {
  uploadId: number;
  name: string;
  sent: number;
  total: number;
  done: boolean;
  error: string | null;
}

/** Pluck the FileSystemEntry off a DataTransferItem — supports both
 *  the modern `getAsEntry()` (TC39 file-system access) and the legacy
 *  `webkitGetAsEntry()` that Chromium-based webviews still expose. */
function entryFromItem(item: DataTransferItem): FileSystemEntry | null {
  // Modern API isn't typed in stock lib.dom yet; fall back to the
  // ubiquitous Chromium one.
  type WithEntry = DataTransferItem & {
    getAsEntry?: () => FileSystemEntry | null;
    webkitGetAsEntry?: () => FileSystemEntry | null;
  };
  const i = item as WithEntry;
  return i.webkitGetAsEntry?.() ?? i.getAsEntry?.() ?? null;
}

async function readAllEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  // readEntries returns at most ~100 entries per call; loop until it
  // returns empty.
  const out: FileSystemEntry[] = [];
  for (;;) {
    const batch: FileSystemEntry[] = await new Promise((resolve, reject) =>
      reader.readEntries((entries) => resolve(entries as FileSystemEntry[]), reject),
    );
    if (batch.length === 0) return out;
    out.push(...batch);
  }
}

function getFile(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

/// Join a parent dir and a filename while keeping root (`/`) tidy.
function joinRemote(dir: string, name: string): string {
  if (dir === '/' || dir === '') return `/${name}`;
  return `${dir.replace(/\/+$/, '')}/${name}`;
}

type RemoteFile = Pick<SftpEntry, 'full_path' | 'name'>;
type PasteBatch = {
  connectionId: number;
  directory: string;
  pending: RemoteFile[];
  copied: number;
  skipped: number;
  failed: number;
};

function isRegularRemoteFile(entry: SftpEntry): boolean {
  return !entry.is_dir && !entry.is_symlink && !entry.is_special;
}

type PendingPrompt =
  | { kind: 'mkdir' }
  | { kind: 'rename'; entry: SftpEntry }
  | { kind: 'duplicate'; entry: SftpEntry; connectionId: number }
  | { kind: 'paste-conflict'; entry: RemoteFile; batch: PasteBatch };

type PendingConfirm =
  | { kind: 'delete'; entry: SftpEntry };

/** Row gap and horizontal padding of a list row (Tailwind gap-2 / px-2),
 *  counted when deciding how wide the list must be before it scrolls. */
const ROW_GAP_PX = 8;
const ROW_PAD_PX = 8;

/** `grid-template-columns` for header and file rows. Name is at least the
 *  stored width and grows to fill spare pane width; Size is fixed to its
 *  stored width; Modified has a fixed timestamp width; Mode never changes (nine monospace chars). */
function sftpGridTemplate(c: SftpColumns): string {
  return `minmax(${c.name}px, 1fr) ${c.size}px ${FILE_MODIFIED_COL_W}px ${SFTP_MODE_COL_W}px`;
}

/** Total width the columns need; past the pane width the list scrolls
 *  horizontally rather than squeezing Name below its stored width. */
function sftpColumnsMinWidth(c: SftpColumns): number {
  return c.name + c.size + FILE_MODIFIED_COL_W + SFTP_MODE_COL_W + 3 * ROW_GAP_PX + 2 * ROW_PAD_PX;
}

export function SftpPane({ tab, isVisible = true, onEzEdit, compareBaseline, onCompare, comparisonPath }: {
  tab: Tab;
  isVisible?: boolean;
  onEzEdit: (connectionId: number, path: string) => void;
  compareBaseline: string | null;
  onCompare: (connectionId: number, path: string) => void;
  comparisonPath: string | null;
}) {
  const now = useFileListNow(isVisible);
  const [entries, setEntries] = useState<SftpEntry[]>([]);
  const [sort, setSort] = useState(DEFAULT_FILE_SORT);
  const onSort = (column: FileSortColumn) => setSort((current) => nextFileSort(current, column));
  const sortedEntries = useMemo(
    () => sortFileEntries(entries, sort, (entry) => remoteFileModified(entry.mtime_unix)),
    [entries, sort],
  );
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [transfers, setTransfers] = useState<TrackedTransfer[]>([]);
  const paneWidth = useTabs((s) => s.sftpPaneWidth);
  const columns = useTabs((s) => s.sftpColumns);
  const template = sftpGridTemplate(columns);
  // Connection id the SFTP subsystem was opened on. Compared with the
  // tab's live id, so a reconnect (manual or automatic) re-opens SFTP on
  // the new connection instead of listing against one that has no SFTP.
  const [openedOn, setOpenedOn] = useState<number | null>(null);
  const opened = openedOn !== null && openedOn === tab.connectionId;
  const [navigatingUp, setNavigatingUp] = useState(false);
  const navigatingUpRef = useRef(false);
  const currentPath = tab.cwd.replace(/\/+$/, '') || '/';
  const parentPath = currentPath.slice(0, currentPath.lastIndexOf('/')) || '/';
  const [dragOver, setDragOver] = useState(false);
  const [dragOut, setDragOut] = useState<number | null>(null);
  const [paneTransfer, setPaneTransfer] = useState<string | null>(null);
  const paneTransferLock = useRef(false);
  const remoteDragCancel = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => remoteDragCancel.current?.(), [tab.connectionId, isVisible]);
  const [prompt, setPrompt] = useState<PendingPrompt | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [copiedFiles, setCopiedFiles] = useState<{ connectionId: number; entries: RemoteFile[] } | null>(null);
  const [pasting, setPasting] = useState(false);
  const pasteLock = useRef(false);
  const canCopyFiles = opened && tab.status === 'connected' && tab.session.session_kind === 'ssh';
  const canPasteFiles = canCopyFiles && !pasting && !prompt && copiedFiles !== null
    && copiedFiles.connectionId === tab.connectionId;
  const [dirJobs, setDirJobs] = useState<DirJob[]>([]);
  const [streamingUploads, setStreamingUploads] = useState<StreamingUpload[]>([]);
  // Selection state for multi-file drag-out. Set of `full_path`
  // values that are currently selected. `anchor` is the last
  // plain-clicked row, used as the start of a shift+click range.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const fileListRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const nextDirJobId = useRef(1);
  const setCwd = useTabs((s) => s.setCwd);
  const setSftpColumn = useTabs((s) => s.setSftpColumn);
  const persistSftpColumns = useTabs((s) => s.persistSftpColumns);
  const setNameWidth = useCallback((w: number) => setSftpColumn('name', w), [setSftpColumn]);
  const setSizeWidth = useCallback((w: number) => setSftpColumn('size', w), [setSftpColumn]);

  // Bumped by every listing request; a response that comes back after a
  // newer request (fast clicking through slow, link-heavy folders) is
  // dropped instead of overwriting the newer listing.
  const listSeq = useRef(0);
  const refresh = useCallback(async () => {
    if (tab.connectionId == null || !opened) return;
    // Skip the listing IPC when the pane is hidden (display:none in
    // non-tabs view modes). The pane stays mounted so its local state
    // survives mode flips, but the user can't see results — and we
    // shouldn't be hitting the remote with sftpList while invisible.
    if (!isVisible) return;
    const seq = ++listSeq.current;
    try {
      setError(null);
      const list = await api.sftpList(tab.connectionId, tab.cwd);
      if (seq !== listSeq.current) return;
      setEntries(list);
    } catch (e) {
      if (seq !== listSeq.current) return;
      setError(errMessage(e));
    }
  }, [tab.connectionId, tab.cwd, opened, isVisible]);

  const latestRefresh = useRef(refresh);
  useEffect(() => { latestRefresh.current = refresh; }, [refresh]);
  useEffect(() => { setCopiedFiles(null); }, [tab.connectionId]);

  // Open the SFTP subsystem when the pane is shown on a connected tab, and
  // again whenever the tab's connection changes (reconnect). `opened` gates
  // the list call so we don't fire before the subsystem hand-shake
  // completes. Only the first open jumps to the remote home; a reopen
  // keeps the directory the user was in.
  useEffect(() => {
    const cid = tab.connectionId;
    // Hidden panes (other tabs) wait until shown, so a reconnect of many
    // background tabs doesn't open an SFTP channel on each one at once.
    if (cid == null || !tab.sftpOpen || opened || !isVisible) return;
    const firstOpen = openedOn === null;
    let cancelled = false;
    (async () => {
      try {
        await api.sftpOpen(cid);
        if (cancelled) return;
        if (firstOpen) {
          const home = await api.sftpRealpath(cid, '.').catch(() => '/');
          if (cancelled) return;
          setCwd(tab.tabId, home || '/');
        }
        setError(null);
        setOpenedOn(cid);
      } catch (e) {
        if (!cancelled) setError(errMessage(e));
      }
    })();
    return () => { cancelled = true; };
  }, [tab.connectionId, tab.sftpOpen, tab.tabId, opened, openedOn, isVisible, setCwd]);

  // Reload on cwd change (post-open).
  useEffect(() => { refresh(); }, [refresh]);

  // Clear multi-selection when the cwd changes — selected paths
  // belong to a different directory and shouldn't survive navigation.
  // cwd lives in a zustand store mutated from many places
  // (breadcrumb clicks, double-click on a folder, restore from
  // tab-store), so doing this in an effect is cleaner than clearing
  // at every cwd-mutation site.
  useEffect(() => {
    setSelected(new Set());
    setAnchor(null);
  }, [tab.cwd]);

  async function navigateToAddress(address: string) {
    const cid = tab.connectionId;
    if (cid == null || !opened) throw new Error('SFTP is not connected.');
    const requested = address.startsWith('/') ? address : joinRemote(tab.cwd, address);
    const resolved = await api.sftpRealpath(cid, requested);
    // Check that the target is a readable directory before changing the address.
    await api.sftpList(cid, resolved);
    const current = useTabs.getState().tabs.find((t) => t.tabId === tab.tabId);
    if (current?.connectionId !== cid || current.cwd !== tab.cwd) return;
    setCwd(tab.tabId, resolved);
  }

  function navigateInto(e: SftpEntry) {
    // Folder links have is_dir set, so they open like folders. A link we
    // couldn't resolve in time is tried too; the listing reports an error
    // if it isn't a folder after all.
    if (canOpen(e)) setCwd(tab.tabId, e.full_path);
    else if (e.link_broken) {
      toast.danger('Broken link', `${e.name} points to ${displayTarget(e.link_target) || 'a missing target'}.`);
    }
  }

  async function navigateUp() {
    if (!opened || tab.status !== 'connected' || currentPath === '/' || navigatingUpRef.current) return;
    navigatingUpRef.current = true;
    setNavigatingUp(true);
    try {
      await navigateToAddress(parentPath);
    } catch (e) {
      toast.danger('폴더 이동 실패', errMessage(e));
    } finally {
      navigatingUpRef.current = false;
      setNavigatingUp(false);
    }
  }

  async function copyAbsolutePaths(paths: string[]) {
    if (paths.length === 0) return;
    try {
      await writeText(paths.join('\n'));
      toast.success('절대경로 복사 완료', paths.length === 1 ? paths[0] : `${paths.length}개 경로`);
    } catch (error) {
      toast.danger('절대경로 복사 실패', errMessage(error));
    }
  }

  function copyRemoteFiles(selection: SftpEntry[]) {
    const cid = tab.connectionId;
    if (!canCopyFiles || cid == null) return;
    const files = selection.filter(isRegularRemoteFile)
      .map(({ full_path, name }) => ({ full_path, name }));
    if (files.length === 0) return;
    setCopiedFiles({ connectionId: cid, entries: files });
    toast.success('SFTP 파일 복사', `${files.length}개. 대상 폴더에서 Ctrl+V`);
  }

  function verifyPasteConnection(batch: PasteBatch) {
    const current = useTabs.getState().tabs.find((t) => t.tabId === tab.tabId);
    if (current?.connectionId !== batch.connectionId || current.status !== 'connected') {
      throw new Error('SSH 연결이 바뀌었습니다. 파일을 다시 복사하세요.');
    }
  }

  async function runPaste(batch: PasteBatch, retryName?: string) {
    if (pasteLock.current) return;
    pasteLock.current = true;
    setPasting(true);
    try {
      if (retryName !== undefined) {
        verifyPasteConnection(batch);
        const entry = batch.pending[0];
        if (!await api.sftpCopyFile(batch.connectionId, entry.full_path, batch.directory, retryName)) {
          throw new Error('이 이름도 이미 사용 중입니다.');
        }
        batch.pending.shift();
        batch.copied++;
      }
      setPrompt(null);
      while (batch.pending.length > 0) {
        verifyPasteConnection(batch);
        const entry = batch.pending[0];
        try {
          const copied = await api.sftpCopyFile(batch.connectionId, entry.full_path, batch.directory, entry.name);
          if (!copied) {
            setPrompt({ kind: 'paste-conflict', entry, batch });
            return;
          }
          batch.copied++;
        } catch (error) {
          batch.failed++;
          toast.danger(`파일 복사 실패: ${entry.name}`, errMessage(error));
        }
        batch.pending.shift();
      }
      const summary = `복사 ${batch.copied}개 · 건너뜀 ${batch.skipped}개 · 실패 ${batch.failed}개`;
      if (batch.failed) toast.danger('SFTP 붙여넣기 결과', summary);
      else toast.success('SFTP 붙여넣기 완료', summary);
    } finally {
      setPasting(false);
      pasteLock.current = false;
      void latestRefresh.current();
    }
  }

  function continuePaste(batch: PasteBatch) {
    void runPaste(batch).catch((error) => {
      setPrompt(null);
      toast.danger('SFTP 붙여넣기 중단', errMessage(error));
    });
  }

  function pasteRemoteFiles(directory: string) {
    if (!canPasteFiles || !copiedFiles || pasteLock.current) return;
    continuePaste({
      connectionId: copiedFiles.connectionId, directory,
      pending: [...copiedFiles.entries], copied: 0, skipped: 0, failed: 0,
    });
  }

  function handleFileClipboardKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!isVisible || prompt || confirm || !event.ctrlKey || event.altKey || event.metaKey) return;
    const key = event.key.toLowerCase();
    if (key !== 'c' && (key !== 'v' || event.shiftKey)) return;
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, [contenteditable="true"]')) return;
    if (key === 'v') {
      if (!canPasteFiles || event.repeat) return;
      event.preventDefault();
      event.stopPropagation();
      setMenu(null);
      pasteRemoteFiles(tab.cwd);
      return;
    }
    if (!fileListRef.current?.contains(target) && !target.closest('[role="menu"]')) return;
    const selection = sortedEntries.filter((entry) => selected.has(entry.full_path));
    if (event.shiftKey ? selection.length === 0 : !canCopyFiles || !selection.some(isRegularRemoteFile)) return;
    event.preventDefault();
    event.stopPropagation();
    setMenu(null);
    if (event.shiftKey) void copyAbsolutePaths(selection.map((entry) => entry.full_path));
    else copyRemoteFiles(selection);
  }

  function openContext(e: SftpEntry, x: number, y: number) {
    const cid = tab.connectionId;
    if (cid == null) return;
    // Right-clicking an unselected row makes it the shortcut target too.
    const paths = selected.has(e.full_path)
      ? sortedEntries.filter((entry) => selected.has(entry.full_path)).map((entry) => entry.full_path)
      : [e.full_path];
    if (!selected.has(e.full_path)) {
      setSelected(new Set([e.full_path]));
      setAnchor(e.full_path);
    }
    const items: MenuItem[] = [{
      label: '절대경로 복사',
      shortcut: 'Ctrl+Shift+C',
      onClick: () => { void copyAbsolutePaths(paths); },
    }, { separator: true }];
    if (tab.session.session_kind === 'ssh') {
      const selection = sortedEntries.filter((entry) => paths.includes(entry.full_path));
      items.unshift(
        { label: '파일 복사', shortcut: 'Ctrl+C', disabled: !canCopyFiles || !selection.some(isRegularRemoteFile),
          onClick: () => copyRemoteFiles(selection) },
        { label: '여기에 붙여넣기', disabled: !canPasteFiles,
          onClick: () => pasteRemoteFiles(e.is_dir && !e.is_symlink ? e.full_path : tab.cwd) },
      );
    }
    if (tab.session.session_kind === 'ssh' && canDownload(e)) {
      items.push({
        label: 'ezedit',
        disabled: !opened || tab.status !== 'connected',
        onClick: () => onEzEdit(cid, e.full_path),
      });
    }
    if (isVisible && tab.session.session_kind === 'ssh' && !e.is_dir && !e.is_symlink && !e.is_special && paths.length === 1) {
      items.push({
        label: '기준 파일과 비교',
        disabled: !compareBaseline || !opened || tab.status !== 'connected',
        onClick: () => onCompare(cid, e.full_path),
      });
    }
    // If the right-clicked file is part of an active multi-selection,
    // Download applies to every selected non-directory entry and prompts
    // once for a destination folder. Otherwise it falls back to the
    // single-file save-as flow on the right-clicked entry.
    const multiTargets =
      canDownload(e) && selected.has(e.full_path) && selected.size > 1
        ? entries.filter((ent) => selected.has(ent.full_path) && canDownload(ent))
        : null;
    if (multiTargets && multiTargets.length > 1) {
      items.push({
        label: `Download ${multiTargets.length} files…`,
        onClick: async () => {
          try {
            const destDir = await openDialog({
              directory: true,
              multiple: false,
              title: 'Download to folder',
            });
            if (typeof destDir !== 'string') return;
            // Honour the OS path separator implied by the picked
            // folder. Tauri's open-dialog returns native paths, so a
            // Windows pick contains `\` and a POSIX pick contains `/`.
            const sep = destDir.includes('\\') && !destDir.includes('/') ? '\\' : '/';
            const base = destDir.replace(/[\\/]+$/, '');
            const newTransfers: TrackedTransfer[] = [];
            for (const ent of multiTargets) {
              // The name comes from the server: never let it pick a path
              // outside the folder the user chose (the backend re-checks).
              if (!isSafeLocalName(ent.name)) {
                toast.danger('Skipped unsafe file name', ent.name);
                continue;
              }
              try {
                const localPath = `${base}${sep}${ent.name}`;
                const t = await api.sftpDownload(cid, ent.full_path, localPath);
                newTransfers.push({ transferId: t.transfer_id, label: `download ${ent.name}` });
              } catch (er) {
                toast.danger(`Download failed: ${ent.name}`, errMessage(er));
              }
            }
            if (newTransfers.length) setTransfers((prev) => [...prev, ...newTransfers]);
          } catch (er) {
            toast.danger('Download failed', errMessage(er));
          }
        },
      });
    } else if (canDownload(e)) {
      items.push({
        label: 'Download…',
        onClick: async () => {
          try {
            const local = await saveDialog({ defaultPath: e.name });
            if (typeof local === 'string') {
              const t = await api.sftpDownload(cid, e.full_path, local);
              setTransfers((prev) => [...prev, { transferId: t.transfer_id, label: `download ${e.name}` }]);
            }
          } catch (er) {
            toast.danger('Download failed', errMessage(er));
          }
        },
      });
    }
    if (tab.session.session_kind === 'ssh' && !e.is_dir && !e.is_symlink && !e.is_special && paths.length === 1) {
      items.push({ label: '파일 복제…', disabled: !opened || tab.status !== 'connected', onClick: () => setPrompt({ kind: 'duplicate', entry: e, connectionId: cid }) });
    }
    items.push({ label: 'Rename…', onClick: () => setPrompt({ kind: 'rename', entry: e }) });
    items.push({ label: 'Delete', danger: true, onClick: () => setConfirm({ kind: 'delete', entry: e }) });
    items.push({ separator: true });
    items.push({ label: 'New directory…', disabled: !opened || tab.status !== 'connected', onClick: () => setPrompt({ kind: 'mkdir' }) });
    setMenu({ x, y, items });
  }

  /// Single-file upload over SFTP. Streams the File in 1 MB chunks
  /// via begin/chunk/finish so we don't have to fit the whole thing
  /// in webview memory (the old `sftp_upload_bytes` path effectively
  /// capped at 256 MB for that reason). Errors surface per-chunk
  /// because each chunk acks individually — disk-full or permission
  /// failures stop the upload immediately rather than after the last
  /// byte is shipped.
  async function uploadOneFile(cid: number, f: File, remotePath: string): Promise<boolean> {
    if (f.size > UPLOAD_CAP_BYTES) {
      const cap_gb = (UPLOAD_CAP_BYTES / (1024 ** 3)).toFixed(0);
      toast.danger(
        'File too large',
        `${f.name} is ${(f.size / (1024 ** 3)).toFixed(1)} GB — drag-drop cap is ${cap_gb} GB.`,
      );
      return false;
    }

    let uploadId: number | null = null;
    try {
      uploadId = await api.sftpUploadBegin(cid, remotePath);
      const id = uploadId;
      setStreamingUploads((prev) => [
        ...prev,
        { uploadId: id, name: f.name, sent: 0, total: f.size, done: false, error: null },
      ]);
      for (let off = 0; off < f.size; off += UPLOAD_CHUNK_BYTES) {
        const end = Math.min(off + UPLOAD_CHUNK_BYTES, f.size);
        const buf = new Uint8Array(await f.slice(off, end).arrayBuffer());
        // Array.from on a Uint8Array is the path Tauri's JSON-IPC
        // expects for `Vec<u8>` — slow but the alternative (binary
        // IPC) isn't wired in our build yet.
        await api.sftpUploadChunk(id, Array.from(buf));
        setStreamingUploads((prev) =>
          prev.map((u) => (u.uploadId === id ? { ...u, sent: end } : u)),
        );
      }
      await api.sftpUploadFinish(id);
      setStreamingUploads((prev) =>
        prev.map((u) => (u.uploadId === id ? { ...u, done: true } : u)),
      );
      // Self-clear the entry after a moment so finished uploads
      // don't accumulate forever in the strip.
      setTimeout(() => {
        setStreamingUploads((prev) => prev.filter((u) => u.uploadId !== id));
      }, 1500);
      return true;
    } catch (er) {
      const msg = errMessage(er);
      toast.danger(`Upload failed: ${f.name}`, msg);
      if (uploadId != null) {
        const id = uploadId;
        setStreamingUploads((prev) =>
          prev.map((u) => (u.uploadId === id ? { ...u, done: true, error: msg } : u)),
        );
        try { await api.sftpUploadAbort(id); } catch { /* best effort */ }
        setTimeout(() => {
          setStreamingUploads((prev) => prev.filter((u) => u.uploadId !== id));
        }, 4000);
      }
      return false;
    }
  }

  /// Idempotent mkdir: best-effort, swallows "exists" errors so a
  /// directory tree can be re-uploaded over itself. We don't list
  /// first because that's a round-trip; trying to create and tolerating
  /// the failure is one IPC.
  async function ensureRemoteDir(cid: number, path: string): Promise<void> {
    try { await api.sftpMkdir(cid, path); } catch { /* assume already exists */ }
  }

  /// Walk a dropped FileSystemDirectoryEntry, mkdir its descendants on
  /// the remote and upload each leaf file. Updates the supplied DirJob
  /// as we go so the in-pane progress strip shows total / done counts.
  async function uploadDirectoryEntry(
    cid: number,
    dirEntry: FileSystemDirectoryEntry,
    remoteRoot: string,
    jobId: number,
  ): Promise<void> {
    const reader = dirEntry.createReader();
    const children = await readAllEntries(reader);
    for (const child of children) {
      const childRemote = joinRemote(remoteRoot, child.name);
      if (child.isDirectory) {
        await ensureRemoteDir(cid, childRemote);
        setDirJobs((js) =>
          js.map((j) => (j.id === jobId ? { ...j, total: j.total + 1, done: j.done + 1 } : j)),
        );
        await uploadDirectoryEntry(cid, child as FileSystemDirectoryEntry, childRemote, jobId);
      } else {
        const f = await getFile(child as FileSystemFileEntry).catch(() => null);
        setDirJobs((js) =>
          js.map((j) => (j.id === jobId ? { ...j, total: j.total + 1 } : j)),
        );
        const ok = f ? await uploadOneFile(cid, f, childRemote) : false;
        setDirJobs((js) =>
          js.map((j) => (j.id === jobId
            ? { ...j, done: j.done + (ok ? 1 : 0), failed: j.failed + (ok ? 0 : 1) }
            : j),
          ),
        );
      }
    }
  }

  /// Shared drop handler used by both the pane-wide drop zone and the
  /// per-folder drop targets. Mixes single files (legacy
  /// dataTransfer.files path) with full directory walks via
  /// webkitGetAsEntry. We don't `await` the file/directory uploads in
  /// sequence here — Promise.all lets the parallel uploads race, which
  /// is fine because each `sftpUploadBytes` opens its own write handle.
  async function uploadDataTransfer(targetDir: string, dt: DataTransfer | null) {
    const cid = tab.connectionId;
    if (cid == null || !dt) return;

    // SYNCHRONOUS snapshot — DataTransferItem references are invalidated
    // as soon as the drop handler yields (HTML5 spec; Chromium enforces).
    // Anything we need from `dt.items` / `dt.files` must be captured
    // before the first `await`, or subsequent entries come back null.
    type Work = { kind: 'file'; file: File; remote: string }
              | { kind: 'dir';  entry: FileSystemDirectoryEntry; remote: string; rootName: string };
    const fileWork: Extract<Work, { kind: 'file' }>[] = [];
    const dirWork:  Extract<Work, { kind: 'dir'  }>[] = [];

    const items = Array.from(dt.items ?? []);
    if (items.length > 0) {
      for (const it of items) {
        if (it.kind !== 'file') continue;
        const e = entryFromItem(it);
        if (e?.isDirectory) {
          dirWork.push({
            kind: 'dir',
            entry: e as FileSystemDirectoryEntry,
            remote: joinRemote(targetDir, e.name),
            rootName: e.name,
          });
        } else {
          // Use getAsFile() (sync) instead of FileSystemFileEntry.file
          // (async) so we don't yield the event loop mid-iteration.
          const f = it.getAsFile();
          if (f) fileWork.push({
            kind: 'file', file: f, remote: joinRemote(targetDir, f.name || 'upload'),
          });
        }
      }
    } else {
      for (const f of Array.from(dt.files ?? [])) {
        fileWork.push({
          kind: 'file', file: f, remote: joinRemote(targetDir, f.name || 'upload'),
        });
      }
    }

    if (fileWork.length === 0 && dirWork.length === 0) return;

    for (const f of fileWork) {
      void uploadOneFile(cid, f.file, f.remote);
    }

    for (const d of dirWork) {
      // Dropping folder "x" where the current listing already has a
      // *file* (or a link to one) called "x": mkdir would fail and every
      // child upload after it too. Say so once instead.
      if (targetDir === tab.cwd) {
        const clash = entries.find((en) => en.name === d.rootName && !en.is_dir);
        if (clash) {
          toast.danger(
            `Can't upload folder "${d.rootName}"`,
            clash.is_symlink
              ? 'A link with that name already exists here and it points to a file.'
              : 'A file with that name already exists here.',
          );
          continue;
        }
      }
      const jobId = nextDirJobId.current++;
      setDirJobs((js) => [...js, {
        id: jobId, rootName: d.rootName, total: 1, done: 0, failed: 0, finished: false,
      }]);
      await ensureRemoteDir(cid, d.remote);
      setDirJobs((js) => js.map((j) => (j.id === jobId ? { ...j, done: 1 } : j)));
      try {
        await uploadDirectoryEntry(cid, d.entry, d.remote, jobId);
      } catch (er) {
        toast.danger(`Directory upload failed: ${d.rootName}`, errMessage(er));
      }
      setDirJobs((js) => js.map((j) => (j.id === jobId ? { ...j, finished: true } : j)));
    }

    setTimeout(refresh, 500);
  }

  function handleDrop(ev: React.DragEvent) {
    ev.preventDefault();
    setDragOver(false);
    void uploadDataTransfer(tab.cwd, ev.dataTransfer);
  }

  function handleFolderDrop(folder: SftpEntry, ev: React.DragEvent) {
    // Per-folder drop: upload INTO the folder, not next to it.
    void uploadDataTransfer(folder.full_path, ev.dataTransfer);
  }

  /// Row mousedown handler. Updates selection per the standard
  /// file-manager idiom: plain click replaces, Ctrl/Cmd toggles,
  /// Shift extends a range from the last plain-clicked row.
  function handleRowMouseDown(entry: SftpEntry, ev: React.MouseEvent) {
    if (ev.button !== 0) return;
    const path = entry.full_path;
    if (ev.ctrlKey || ev.metaKey) {
      setSelected((cur) => {
        const next = new Set(cur);
        if (next.has(path)) next.delete(path); else next.add(path);
        return next;
      });
      setAnchor(path);
      return;
    }
    if (ev.shiftKey && anchor) {
      const ai = sortedEntries.findIndex((e) => e.full_path === anchor);
      const bi = sortedEntries.findIndex((e) => e.full_path === path);
      if (ai >= 0 && bi >= 0) {
        const [lo, hi] = ai <= bi ? [ai, bi] : [bi, ai];
        setSelected(new Set(sortedEntries.slice(lo, hi + 1).map((e) => e.full_path)));
      }
      return;
    }
    // Plain click. If the row is already part of a multi-selection,
    // leave selection intact so a subsequent drag carries everything.
    // Otherwise reset to just this row.
    if (!selected.has(path)) {
      setSelected(new Set([path]));
    }
    setAnchor(path);
  }

  // Pointer drag stays inside the webview; Explorer still uses Download…
  function startFileDrag(entry: SftpEntry, event: React.PointerEvent) {
    const connectionId = tab.connectionId;
    if (!isVisible || !canCopyFiles || paneTransferLock.current || connectionId == null
      || !isRegularRemoteFile(entry) || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const items = selected.has(entry.full_path)
      ? sortedEntries.filter((item) => selected.has(item.full_path) && isRegularRemoteFile(item))
      : [entry];
    const files = items.map(({ full_path: path, name }) => ({ path, name }));
    remoteDragCancel.current?.();
    let hovered: HTMLElement | null = null;
    const targetAt = (x: number, y: number) =>
      document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-local-drop-dir]') ?? null;
    remoteDragCancel.current = beginPointerDrag(event, {
      onDragStart: () => setDragOut(files.length),
      onDragMove: (x, y) => {
        const target = targetAt(x, y);
        if (target === hovered) return;
        if (hovered) delete hovered.dataset.paneDropHover;
        hovered = target;
        if (hovered) hovered.dataset.paneDropHover = 'true';
      },
      onDrop: (x, y) => {
        const directory = targetAt(x, y)?.dataset.localDropDir;
        if (directory) dispatchPaneFileDrop({ connectionId, direction: 'download', directory, files });
      },
      onEnd: () => {
        if (hovered) delete hovered.dataset.paneDropHover;
        setDragOut(null);
      },
    });
  }

  const onPaneFileDrop = useEffectEvent(async (drop: PaneFileDrop) => {
    if (!isVisible || !canCopyFiles || prompt || confirm || paneTransferLock.current
      || drop.connectionId !== tab.connectionId || !drop.files.length) return;
    paneTransferLock.current = true;
    let copied = 0;
    const skipped: string[] = [];
    let failed = 0;
    const upload = drop.direction === 'upload';
    const action = upload ? '업로드' : '다운로드';
    try {
      for (const [idx, file] of drop.files.entries()) {
        const current = useTabs.getState().tabs.find((item) => item.tabId === tab.tabId);
        if (current?.connectionId !== drop.connectionId || current.status !== 'connected') {
          failed += drop.files.length - idx;
          break;
        }
        setPaneTransfer(`${action} ${idx + 1}/${drop.files.length} · ${file.name}`);
        try {
          if (!upload && !isSafeLocalName(file.name)) throw new Error('Windows에서 사용할 수 없는 파일 이름입니다.');
          const local = upload ? file.path : joinLocalChild(drop.directory, file.name);
          const remote = upload ? joinRemote(drop.directory, file.name) : file.path;
          if (await api.sftpCopyBetweenPanes(drop.connectionId, local, remote, upload)) copied++;
          else skipped.push(file.name);
        } catch (error) {
          failed++;
          toast.danger(`${action} 실패: ${file.name}`, errMessage(error));
        }
      }
      const summary = `복사 ${copied}개 · 같은 이름 건너뜀 ${skipped.length}개 · 실패 ${failed}개`;
      const details = skipped.length ? `${summary} · ${skipped.slice(0, 3).join(', ')}` : summary;
      if (failed) toast.danger(`${action} 결과`, details);
      else if (skipped.length) toast.info(`${action} 결과`, details);
      else toast.success(`${action} 완료`, summary);
    } finally {
      paneTransferLock.current = false;
      setPaneTransfer(null);
      if (upload) void latestRefresh.current();
      else window.dispatchEvent(new Event('ezterm:local-files-changed'));
    }
  });

  useEffect(() => {
    const listener = (event: Event) => { void onPaneFileDrop((event as CustomEvent<PaneFileDrop>).detail); };
    window.addEventListener(PANE_FILE_DROP, listener);
    return () => window.removeEventListener(PANE_FILE_DROP, listener);
  }, []);

  async function handleUploadClick() {
    const cid = tab.connectionId;
    if (cid == null) return;
    try {
      const picked = await openDialog({ multiple: true });
      // Tauri returns string | string[] | null depending on `multiple`.
      // Normalise to an array so the loop below handles both shapes.
      const paths = Array.isArray(picked) ? picked : typeof picked === 'string' ? [picked] : [];
      if (paths.length === 0) return;
      const newTransfers: TrackedTransfer[] = [];
      for (const p of paths) {
        const name = p.split(/[\\/]/).pop() ?? 'upload';
        const remote = joinRemote(tab.cwd, name);
        try {
          const t = await api.sftpUpload(cid, p, remote);
          newTransfers.push({ transferId: t.transfer_id, label: `upload ${name}` });
        } catch (er) {
          toast.danger(`Upload failed: ${name}`, errMessage(er));
        }
      }
      if (newTransfers.length) setTransfers((prev) => [...prev, ...newTransfers]);
      setTimeout(refresh, 500);
    } catch (er) {
      toast.danger('Upload failed', errMessage(er));
    }
  }

  return (
    <div
      className="h-full border-r border-border bg-surface flex flex-col min-h-0 shrink-0 relative data-[pane-drop-hover=true]:ring-2 data-[pane-drop-hover=true]:ring-inset data-[pane-drop-hover=true]:ring-accent"
      data-sftp-drop-dir={canCopyFiles && isVisible ? tab.cwd : undefined}
      data-sftp-drop-connection={canCopyFiles && isVisible ? tab.connectionId : undefined}
      style={{ width: paneWidth }}
      onDragOver={(ev) => {
        ev.preventDefault();
        // WebView2 needs the explicit copy effect to actually fire `drop`
        // for external file drags — `preventDefault` alone covers same-page
        // HTML5 drags but not OS-sourced ones.
        ev.dataTransfer.dropEffect = 'copy';
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(ev) => {
        // Ignore leaves into child elements — only clear when leaving the
        // pane bounds entirely.
        const r = (ev.currentTarget as HTMLDivElement).getBoundingClientRect();
        if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) {
          setDragOver(false);
        }
      }}
      onKeyDownCapture={handleFileClipboardKeyDown}
      onDrop={handleDrop}
    >
      <div className="h-8 px-1.5 border-b border-border flex items-center gap-1 shrink-0">
        <div className="flex-1 min-w-0">
          <SftpBreadcrumb key={`${tab.connectionId}:${tab.cwd}`} path={tab.cwd} onNavigate={navigateToAddress} disabled={!opened} />
        </div>
        <button
          type="button"
          onClick={() => { void navigateUp(); }}
          disabled={!opened || tab.status !== 'connected' || currentPath === '/' || navigatingUp}
          aria-busy={navigatingUp}
          title="상위 폴더로 이동"
          aria-label="상위 폴더로 이동"
          className="icon-btn shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <ArrowUp size={13} />
        </button>
        <button
          type="button"
          onClick={handleUploadClick}
          title="Upload files"
          aria-label="Upload files"
          className="icon-btn"
        >
          <Upload size={13} />
        </button>
        <button
          type="button"
          onClick={refresh}
          title="Refresh"
          aria-label="Refresh"
          className="icon-btn"
        >
          <RefreshCw size={13} />
        </button>
      </div>

      <SftpFavorites key={JSON.stringify([tab.session.session_kind, tab.session.host, tab.session.port, tab.session.username])}
        session={tab.session} path={tab.cwd} enabled={opened && tab.status === 'connected'}
        onNavigate={(path) => setCwd(tab.tabId, path)} />

      {error && (
        <div
          role="alert"
          className="mx-2 mt-1 px-2 py-1 rounded border border-danger/50 bg-danger/10 text-danger text-xs flex items-start gap-2"
        >
          <span className="flex-1 break-words">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
            className="shrink-0 hover:text-fg"
          >
            ×
          </button>
        </div>
      )}

      <div
        ref={fileListRef}
        role="table"
        tabIndex={0}
        onMouseDownCapture={() => fileListRef.current?.focus({ preventScroll: true })}
        aria-label="Remote files"
        className="flex-1 overflow-auto"
        onContextMenu={(event) => {
          // File rows handle their own menu; only handle the list background here.
          if (event.defaultPrevented) return;
          event.preventDefault();
          setMenu({
            x: event.clientX,
            y: event.clientY,
            items: [
              ...(tab.session.session_kind === 'ssh' ? [{
                label: '여기에 붙여넣기', shortcut: 'Ctrl+V', disabled: !canPasteFiles,
                onClick: () => pasteRemoteFiles(tab.cwd),
              }] : []),
              { label: 'New directory…', disabled: !opened || tab.status !== 'connected', onClick: () => setPrompt({ kind: 'mkdir' }) },
            ],
          });
        }}
      >
        {/* Rows are at least as wide as the columns add up to, so when the
            user drags Name wider than the pane the list scrolls sideways
            instead of truncating, and row backgrounds span the full width. */}
        <div
          className="min-h-full flex flex-col"
          style={{ minWidth: `max(100%, ${sftpColumnsMinWidth(columns)}px)` }}
        >
          <div
            role="row"
            style={{ gridTemplateColumns: template }}
            className="grid gap-2 px-2 py-1 text-[11px] text-muted sticky top-0 bg-surface border-b border-border uppercase tracking-wider font-medium z-10"
          >
            <span role="columnheader" aria-sort={sort.column === 'name' ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'} className="relative">
              <FileSortButton column="name" sort={sort} onSort={onSort}>Name</FileSortButton>
              <ResizeHandle
                width={columns.name}
                min={SFTP_COL_MIN.name}
                max={SFTP_COL_MAX.name}
                defaultWidth={SFTP_COL_DEFAULT.name}
                onChange={setNameWidth}
                onChangeEnd={persistSftpColumns}
                reserve={0}
                label="Resize Name column"
              />
            </span>
            <span role="columnheader" aria-sort={sort.column === 'size' ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'} className="relative text-right pr-1.5">
              <FileSortButton column="size" sort={sort} onSort={onSort}>Size</FileSortButton>
              <ResizeHandle
                width={columns.size}
                min={SFTP_COL_MIN.size}
                max={SFTP_COL_MAX.size}
                defaultWidth={SFTP_COL_DEFAULT.size}
                onChange={setSizeWidth}
                onChangeEnd={persistSftpColumns}
                reserve={0}
                label="Resize Size column"
              />
            </span>
            <span role="columnheader" aria-sort={sort.column === 'modified' ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}><FileSortButton column="modified" sort={sort} onSort={onSort}>수정일시</FileSortButton></span>
            <span role="columnheader">Mode</span>
          </div>
          {!opened && tab.sftpOpen && (
            <div className="flex-1 flex items-center justify-center text-muted text-xs gap-2">
              <Loader2 size={14} className="animate-spin" />
              <span>Opening SFTP…</span>
            </div>
          )}
          {opened && entries.length === 0 && (
            <EmptyState icon={Inbox} title="Empty directory" compact />
          )}
          {sortedEntries.map((e) => (
            <SftpFileRow
              comparisonTarget={e.full_path === comparisonPath}
              key={e.full_path}
              entry={e}
              now={now}
              template={template}
              selected={selected.has(e.full_path)}
              onOpen={navigateInto}
              onContext={openContext}
              onFolderDrop={handleFolderDrop}
              onSelectMouseDown={handleRowMouseDown}
              onFilePointerDown={startFileDrag}
              dropDirectory={canCopyFiles && isVisible && e.is_dir && !e.is_symlink ? e.full_path : undefined}
            />
          ))}
        </div>
      </div>
      <DirectoryJobs jobs={dirJobs} onClear={(id) =>
        setDirJobs((js) => js.filter((j) => j.id !== id))
      } />
      {pasting && <div role="status" className="px-2 py-1 text-xs text-muted">SFTP 파일 복사 중…</div>}
      {dragOut != null && <div className="pointer-events-none absolute inset-x-2 bottom-10 z-50 p-2 rounded bg-surface2 border border-accent text-xs shadow-lg">파일 {dragOut}개 · Local files 창으로 놓으면 다운로드합니다.</div>}
      {paneTransfer && <div role="status" className="px-2 py-1 text-xs text-muted truncate">{paneTransfer}</div>}
      <StreamingUploadStatus uploads={streamingUploads} />
      <TransferStatus tracked={transfers} />

      {dragOver && (
        <div className="absolute inset-0 pointer-events-none border-2 border-dashed border-accent bg-accent/10 flex flex-col items-center justify-center overlay-in">
          <UploadCloud size={32} className="text-accent mb-2" strokeWidth={1.5} />
          <div className="text-sm font-medium text-fg">Drop to upload</div>
          <div className="text-xs text-muted mt-0.5 font-mono">{tab.cwd}</div>
        </div>
      )}

      {isVisible && menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}

      {prompt?.kind === 'mkdir' && (
        <PromptDialog
          title="New directory"
          label="Directory name"
          confirmText="Create"
          onCancel={() => setPrompt(null)}
          onConfirm={async (name) => {
            const cid = tab.connectionId;
            if (cid == null) { setPrompt(null); return; }
            await api.sftpMkdir(cid, joinRemote(tab.cwd, name));
            setPrompt(null);
            refresh();
            toast.success('Directory created', name);
          }}
        />
      )}

      {prompt?.kind === 'paste-conflict' && (
        <PromptDialog key={prompt.entry.full_path}
          title={`같은 이름의 파일이 있어요: ${prompt.entry.name}`} label="새 파일 이름"
          initialValue={duplicateName(prompt.entry.name)} confirmText="이름 바꿔 복사" cancelText="건너뛰기"
          onCancel={() => {
            if (pasteLock.current) return;
            prompt.batch.pending.shift();
            prompt.batch.skipped++;
            continuePaste(prompt.batch);
          }}
          onConfirm={(name) => runPaste(prompt.batch, name)} />
      )}

      {prompt?.kind === 'duplicate' && (
        <PromptDialog title={`파일 복제: ${prompt.entry.name}`} label="새 파일 이름"
          initialValue={duplicateName(prompt.entry.name)} confirmText="복제" cancelText="취소"
          onCancel={() => setPrompt(null)} onConfirm={async (name) => {
            if (tab.connectionId !== prompt.connectionId || tab.status !== 'connected') {
              throw new Error('SSH 연결이 바뀌었습니다. 파일 메뉴에서 다시 시도하세요.');
            }
            await api.sftpDuplicate(prompt.connectionId, prompt.entry.full_path, name);
            setPrompt(null);
            refresh();
            toast.success('파일 복제 완료', name);
          }} />
      )}

      {prompt?.kind === 'rename' && (
        <PromptDialog
          title={`Rename "${prompt.entry.name}"`}
          label="New name"
          initialValue={prompt.entry.name}
          confirmText="Rename"
          onCancel={() => setPrompt(null)}
          onConfirm={async (name) => {
            const cid = tab.connectionId;
            if (cid == null) { setPrompt(null); return; }
            const parent = prompt.entry.full_path.replace(/\/[^/]+$/, '') || '/';
            const to = joinRemote(parent, name);
            await api.sftpRename(cid, prompt.entry.full_path, to);
            setPrompt(null);
            refresh();
            toast.success('Renamed', `${prompt.entry.name} → ${name}`);
          }}
        />
      )}

      {confirm?.kind === 'delete' && (
        <ConfirmDialog
          kind="danger"
          title={confirm.entry.is_symlink
            ? `Remove link "${confirm.entry.name}"?`
            : `Delete "${confirm.entry.name}"?`}
          body={deleteConfirmBody(confirm.entry)}
          confirmText="Delete"
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            const cid = tab.connectionId;
            if (cid == null) { setConfirm(null); return; }
            try {
              if (deleteAction(confirm.entry) === 'rmdir') await api.sftpRmdir(cid, confirm.entry.full_path);
              else                                           await api.sftpRemove(cid, confirm.entry.full_path);
              refresh();
              toast.success('Deleted', confirm.entry.name);
            } catch (e) {
              toast.danger('Delete failed', errMessage(e));
            }
            setConfirm(null);
          }}
        />
      )}
      <ResizeHandle
        width={paneWidth}
        min={SFTP_PANE_MIN}
        max={SFTP_PANE_MAX}
        defaultWidth={SFTP_PANE_DEFAULT}
        onChange={useTabs.getState().setSftpPaneWidth}
        onChangeEnd={useTabs.getState().persistSftpPaneWidth}
        reserve={() => TERMINAL_MIN_W + (tab.forwardsOpen ? FORWARDS_PANE_W : 0)}
        label="Resize file pane"
      />
    </div>
  );
}

/** Per-file streaming upload progress (phase A3). Frontend-driven —
 *  each chunk ack advances `sent`. Auto-clears finished entries via
 *  a setTimeout in the parent, but renders nothing if the list is
 *  empty, so the strip collapses when idle. */
function StreamingUploadStatus({ uploads }: { uploads: StreamingUpload[] }) {
  if (uploads.length === 0) return null;
  return (
    <div className="border-t border-border bg-surface2/40 text-xs p-2 space-y-1.5">
      {uploads.map((u) => {
        const pct = u.total > 0 ? Math.floor((u.sent / u.total) * 100) : 0;
        return (
          <div key={u.uploadId} className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="flex-1 truncate text-fg/90">
                {u.error ? '✗ ' : u.done ? '✓ ' : ''}upload {u.name}
              </span>
              <span className={`tabular-nums ${u.error ? 'text-danger' : 'text-muted'}`}>
                {u.error ? 'failed' : u.done ? 'done' : `${pct}%`}
              </span>
            </div>
            {!u.done && (
              <div className="h-1 bg-surface2 rounded-sm overflow-hidden">
                <div
                  className="h-full bg-accent transition-[width] duration-fast"
                  style={{ width: `${pct}%` }}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Per-tree upload progress, distinct from the per-file TransferStatus
 *  strip beneath it. Shows "uploading dir/ N of M" while we walk a
 *  dropped folder. Finished jobs stick around as a one-line summary
 *  until the user clicks ×; that's intentional so a user can see at a
 *  glance whether anything failed. */
function DirectoryJobs({
  jobs, onClear,
}: { jobs: DirJob[]; onClear: (id: number) => void }) {
  if (jobs.length === 0) return null;
  return (
    <div className="border-t border-border bg-surface2/40 text-xs p-2 space-y-1.5">
      {jobs.map((j) => {
        const pct = j.total > 0 ? Math.floor((j.done / j.total) * 100) : 0;
        const statusText = j.finished
          ? (j.failed > 0
              ? `done (${j.failed} failed)`
              : `done (${j.done} files)`)
          : `${j.done}/${j.total}`;
        return (
          <div key={j.id} className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="flex-1 truncate text-fg/90">
                {j.finished ? '✓ ' : ''}upload {j.rootName}/
              </span>
              <span className={`tabular-nums ${j.failed > 0 ? 'text-danger' : 'text-muted'}`}>
                {statusText}
              </span>
              {j.finished && (
                <button
                  type="button"
                  onClick={() => onClear(j.id)}
                  aria-label="Dismiss"
                  className="text-muted hover:text-fg leading-none px-1"
                >
                  ×
                </button>
              )}
            </div>
            {!j.finished && (
              <div className="h-1 bg-surface2 rounded-sm overflow-hidden">
                <div
                  className="h-full bg-accent transition-[width] duration-fast"
                  style={{ width: `${pct}%` }}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
