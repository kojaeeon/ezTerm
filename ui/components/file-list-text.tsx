import { useEffect, useState } from 'react';
import { fileModifiedHighlight, formatFileModified } from '@/lib/file-date';
import { coloredFileSuffix } from '@/lib/file-extension';

const nowInSeconds = () => Date.now() / 1000;

/** Share one clock per visible pane so rows age without reloading the directory. */
export function useFileListNow(visible = true) {
  const [now, setNow] = useState(nowInSeconds);
  useEffect(() => {
    if (!visible) return;
    const refresh = () => setNow(nowInSeconds());
    const initial = window.setTimeout(refresh, 0);
    const timer = window.setInterval(refresh, 30_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, [visible]);
  return now;
}

export function FileNameText({ name, colorExtension }: { name: string; colorExtension: boolean }) {
  const suffix = colorExtension ? coloredFileSuffix(name) : undefined;
  if (!suffix) return name;
  return (
    <span className="flex min-w-0">
      <span className="truncate">{name.slice(0, suffix.index)}</span>
      <span className="shrink-0" data-file-type={suffix.type}>{name.slice(suffix.index)}</span>
    </span>
  );
}

export function FileModifiedText({ value, now }: { value: number | null | undefined; now: number }) {
  return <span data-file-age={fileModifiedHighlight(value, now)}>{formatFileModified(value)}</span>;
}
