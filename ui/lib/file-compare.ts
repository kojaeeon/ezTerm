export type LineEnding = 'lf' | 'crlf' | 'none';
export type CompareKind = 'equal' | 'replace' | 'delete' | 'insert';
export interface CompareLine {
  number: number;
  segments: { text: string; changed: boolean }[];
  ending: LineEnding;
}
export interface CompareRow {
  kind: CompareKind;
  left: CompareLine | null;
  right: CompareLine | null;
}
export interface CompareFileMeta {
  path: string;
  bytes: number;
  lineCount: number;
  hasBom: boolean;
  lineEndings: LineEnding | 'mixed';
}
export interface CompareResult {
  rows: CompareRow[];
  added: number;
  deleted: number;
  modified: number;
  left: CompareFileMeta;
  right: CompareFileMeta;
  inlineDetail: boolean;
}

export type CompareItem =
  | { type: 'row'; index: number; row: CompareRow }
  | { type: 'fold'; start: number; end: number; key: string };

/** A replace, insert or delete adjoining another changed row is one hunk. */
export function compareHunks(rows: readonly CompareRow[]) {
  return rows.flatMap((row, i) =>
    row.kind !== 'equal' && (i === 0 || rows[i - 1].kind === 'equal') ? [i] : [],
  );
}

/** Hide only long identical regions, leaving three context rows next to changes. */
export function compareItems(
  rows: readonly CompareRow[],
  expanded: ReadonlySet<string>,
): CompareItem[] {
  const out: CompareItem[] = [];
  const keep = (first: number, end: number) => {
    for (let i = first; i < end; i++) out.push({ type: 'row', index: i, row: rows[i] });
  };
  for (let start = 0; start < rows.length;) {
    if (rows[start].kind !== 'equal') { keep(start, start + 1); start++; continue; }
    let end = start + 1;
    while (end < rows.length && rows[end].kind === 'equal') end++;
    const before = start > 0 || end === rows.length ? 3 : 0;
    const after = end < rows.length ? 3 : 0;
    const key = `${start}:${end}`;
    if (end - start > before + after + 6 && !expanded.has(key)) {
      keep(start, start + before);
      out.push({ type: 'fold', start: start + before, end: end - after, key });
      keep(end - after, end);
    } else keep(start, end);
    start = end;
  }
  return out;
}

export const COMPARE_PAGE_ROWS = 400;

/** Find the bounded render page that contains a changed row. */
export function comparePageForRow(items: readonly CompareItem[], rowIndex: number) {
  const position = items.findIndex(item => item.type === 'row' && item.index === rowIndex);
  return position >= 0 ? Math.floor(position / COMPARE_PAGE_ROWS) : 0;
}

export function endingLabel(ending: CompareFileMeta['lineEndings']) {
  switch (ending) {
    case 'crlf': return 'CRLF';
    case 'lf': return 'LF';
    case 'mixed': return '혼합 개행';
    case 'none': return '개행 없음';
  }
}
