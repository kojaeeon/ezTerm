import { describe, expect, it } from 'vitest';
import { fileModifiedHighlight, formatFileModified, remoteFileModified } from './file-date';
import { sortFileEntries } from './file-sort';

describe('file modification highlights', () => {
  const now = new Date(2026, 11, 3, 8, 0).getTime() / 1000;

  it('highlights the last hour and earlier times on the PC’s local date', () => {
    const midnight = new Date(2026, 11, 3).getTime() / 1000;
    expect(fileModifiedHighlight(now - 3600, now)).toBe('recent');
    expect(fileModifiedHighlight(now - 3601, now)).toBe('today');
    expect(fileModifiedHighlight(midnight, now)).toBe('today');
    expect(fileModifiedHighlight(midnight - 1, now)).toBeUndefined();
    expect(fileModifiedHighlight(midnight - 1, midnight)).toBe('recent');
    expect(fileModifiedHighlight(now + 1, now)).toBeUndefined();
    expect(fileModifiedHighlight(null, now)).toBeUndefined();
  });

  it('renders a missing remote timestamp as a dash and sorts it last in either direction', () => {
    const entries = [
      { name: 'missing', is_dir: false, size: 0, mtime: 0 },
      { name: 'known', is_dir: false, size: 0, mtime: now },
    ];
    expect(formatFileModified(remoteFileModified(0))).toBe('—');
    expect(formatFileModified(0)).not.toBe('—');
    for (const direction of ['asc', 'desc'] as const) {
      const sorted = sortFileEntries(entries, { column: 'modified', direction }, (entry) => remoteFileModified(entry.mtime));
      expect(sorted.map((entry) => entry.name)).toEqual(['known', 'missing']);
    }
  });
});
