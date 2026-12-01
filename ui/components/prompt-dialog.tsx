'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';

interface Props {
  title:        string;
  label?:       string;
  initialValue?: string;
  placeholder?: string;
  confirmText?: string;
  cancelText?:  string;
  validate?:    (v: string) => string | null;
  onBrowse?:    () => Promise<string | undefined>;
  children?:    ReactNode;
  onCancel:     () => void;
  onConfirm:    (value: string) => void | Promise<void>;
}

export function PromptDialog({
  title,
  label,
  initialValue = '',
  placeholder,
  confirmText = 'Save',
  cancelText = 'Cancel',
  validate,
  onBrowse,
  children,
  onCancel,
  onConfirm,
}: Props) {
  const [value, setValue] = useState(initialValue);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const pending = busy || browsing;
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); inputRef.current?.select(); }, []);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !pending) { e.preventDefault(); onCancel(); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, pending]);

  async function browse() {
    if (!onBrowse) return;
    setErr(null);
    setBrowsing(true);
    try {
      const chosen = await onBrowse();
      if (chosen) setValue(chosen);
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setBrowsing(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (validate) {
      const problem = validate(value);
      if (problem) { setErr(problem); return; }
    }
    if (!value.trim()) { setErr(`${label ?? 'Value'} is required`); return; }
    setErr(null);
    setBusy(true);
    try {
      await onConfirm(value.trim());
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4 overlay-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="prompt-title"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !pending) onCancel(); }}
    >
      <form
        onSubmit={submit}
        className="w-[440px] max-w-full bg-surface border border-border rounded-md shadow-dialog dialog-in"
      >
        <div className="p-4">
          <h2 id="prompt-title" className="font-semibold text-sm">{title}</h2>
          <div className="flex items-end gap-2 mt-3">
            <label className="block min-w-0 flex-1 space-y-1">
              {label && <span className="text-muted text-xs">{label}</span>}
              <input
                ref={inputRef}
                className="input w-full"
                value={value}
                readOnly={pending}
                placeholder={placeholder}
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
            {onBrowse && <button type="button" onClick={browse} disabled={pending} className="px-3 py-1.5 border border-border rounded text-sm hover:bg-surface2 focus-ring disabled:opacity-50">찾아보기…</button>}
          </div>
          {children && <fieldset disabled={pending} className="mt-3">{children}</fieldset>}
          {err && <div className="text-danger text-xs mt-2">{err}</div>}
        </div>
        <div className="px-4 py-3 border-t border-border bg-surface2/30 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={pending}
            className="px-3 py-1.5 border border-border rounded text-sm hover:bg-surface2 focus-ring"
          >
            {cancelText}
          </button>
          <button
            type="submit"
            disabled={pending}
            className="px-3 py-1.5 bg-accent text-white rounded text-sm font-medium hover:brightness-110 disabled:opacity-50 focus-ring"
          >
            {busy ? `${confirmText}…` : confirmText}
          </button>
        </div>
      </form>
    </div>
  );
}
