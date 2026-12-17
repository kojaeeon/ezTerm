export const PANE_FILE_DROP = 'ezterm:pane-file-drop';

export interface PaneFileDrop {
  connectionId: number;
  direction: 'upload' | 'download';
  directory: string;
  files: { path: string; name: string }[];
}

export function dispatchPaneFileDrop(detail: PaneFileDrop): void {
  window.dispatchEvent(new CustomEvent<PaneFileDrop>(PANE_FILE_DROP, { detail }));
}

export function joinLocalChild(directory: string, name: string): string {
  const separator = directory.startsWith('/') && !directory.startsWith('//') ? '/' : '\\';
  return directory.replace(/[\\/]+$/, '') + separator + name;
}
