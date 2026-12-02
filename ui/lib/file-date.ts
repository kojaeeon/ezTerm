/** Render Unix seconds in the PC's local timezone, independent of locale. */
export function formatFileModified(unixSeconds: number | null | undefined): string {
  if (unixSeconds == null || !Number.isFinite(unixSeconds)) return '—';
  const date = new Date(unixSeconds * 1000);
  if (!Number.isFinite(date.getTime())) return '—';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Enough width for all 19 timestamp characters, even in a narrow pane. */
export const FILE_MODIFIED_COL_W = 160;

/** SFTP and WSL listings use zero when the server has no modification time. */
export function remoteFileModified(unixSeconds: number): number | null {
  return unixSeconds === 0 ? null : unixSeconds;
}

export function fileModifiedHighlight(unixSeconds: number | null | undefined, now: number) {
  if (unixSeconds == null || !Number.isFinite(unixSeconds) || unixSeconds > now) return;
  if (now - unixSeconds <= 3600) return 'recent';

  const today = new Date(now * 1000);
  today.setHours(0, 0, 0, 0);
  if (unixSeconds >= today.getTime() / 1000) return 'today';
}
