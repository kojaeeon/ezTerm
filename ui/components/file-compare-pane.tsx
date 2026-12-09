'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, FileCode2, Loader2, RefreshCw, X } from 'lucide-react';
import { api, errMessage } from '@/lib/tauri';
import { highlightCompareLine } from '@/lib/compare-highlight';
import {
  compareHunks, compareItems, comparePageForRow, COMPARE_PAGE_ROWS, endingLabel,
  type CompareFileMeta, type CompareLine, type CompareResult, type CompareRow,
} from '@/lib/file-compare';
import styles from './file-compare-pane.module.css';

interface Props {
  connectionId: number;
  localPath: string;
  remotePath: string;
  onClose: () => void;
  onLocalEdit: () => void;
  onRemoteEdit: () => void;
}
type Request = { attempt: number; ignore: boolean };
type Snapshot = { attempt: number } & ({ result: CompareResult } | { error: string });

function FileHeading({ label, path, meta }: { label: string; path: string; meta?: CompareFileMeta }) {
  return <div className={styles.fileHeading}>
    <span className={styles.fileLabel}>{label}</span>
    <span className={styles.path} title={path}>{path}</span>
    {meta && <div className={styles.meta}>{meta.lineCount.toLocaleString()}줄 · {meta.bytes.toLocaleString()} B · {endingLabel(meta.lineEndings)}{meta.hasBom ? ' · UTF-8 BOM' : ''}</div>}
  </div>;
}

function LineCell({ line, changed, side, markEnding, path }: {
  line: CompareLine | null; changed: boolean; side: 'left' | 'right'; markEnding: boolean; path: string;
}) {
  const status = !line ? 'gap' : changed ? side === 'left' ? 'delete' : 'insert' : 'equal';
  return <div role="cell" className={styles.cell} data-status={status}>
    <span className={styles.gutter} aria-hidden="true">{line && <>
      <span>{line.number}</span><span>{status === 'delete' ? '−' : status === 'insert' ? '+' : '\u00A0'}</span>
    </>}</span>
    {line && <code className={styles.line} tabIndex={-1} aria-label={`${line.number}줄`}>
      {highlightCompareLine(line.segments, path).map((segment, i) => <span key={i} className={segment.changed ? styles.inline : undefined} data-tone={segment.changed ? undefined : segment.tone}>{segment.text}</span>)}
      {markEnding && <span className={styles.ending} title="줄 끝 차이">{endingLabel(line.ending)}</span>}
    </code>}
  </div>;
}

function FileDiffRow({ row, index, selected, ignore, localPath, remotePath }: {
  row: CompareRow; index: number; selected: boolean; ignore: boolean; localPath: string; remotePath: string;
}) {
  const markEnding = !ignore && row.left !== null && row.right !== null && row.left.ending !== row.right.ending;
  return <div role="row" data-compare-row={index} data-selected={selected || undefined} className={styles.row}>
    <LineCell side="left" path={localPath} line={row.left} changed={row.kind === 'replace' || row.kind === 'delete'} markEnding={markEnding} />
    <LineCell side="right" path={remotePath} line={row.right} changed={row.kind === 'replace' || row.kind === 'insert'} markEnding={markEnding} />
  </div>;
}

/** A comparison is scoped to the tab's current SSH session and never edits either file. */
export function FileComparePane({ connectionId, localPath, remotePath, onClose, onLocalEdit, onRemoteEdit }: Props) {
  const [ignoreLineEndings, setIgnoreLineEndings] = useState(true);
  const [request, setRequest] = useState<Request>({ attempt: 0, ignore: true });
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [selectedHunk, setSelectedHunk] = useState(0);
  const [activePage, setActivePage] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const jumpToHunk = useRef(true);

  const settled = snapshot?.attempt === request.attempt ? snapshot : undefined;
  const result = settled && 'result' in settled ? settled.result : undefined;
  const failure = settled && 'error' in settled ? settled.error : undefined;
  const busy = !settled;
  const hunks = useMemo(() => compareHunks(result?.rows ?? []), [result]);
  const items = useMemo(() => compareItems(result?.rows ?? [], expanded), [result, expanded]);
  const activeStart = hunks[selectedHunk];
  const pages = Math.max(1, Math.ceil(items.length / COMPARE_PAGE_ROWS));
  const page = Math.min(pages - 1, activePage ?? comparePageForRow(items, activeStart ?? 0));
  const pageStart = page * COMPARE_PAGE_ROWS;
  const visibleItems = items.slice(pageStart, pageStart + COMPARE_PAGE_ROWS);


  useEffect(() => {
    let live = true;
    api.fileCompare(connectionId, localPath, remotePath, request.ignore)
      .then((value) => { if (live) setSnapshot({ attempt: request.attempt, result: value }); })
      .catch((e: unknown) => { if (live) setSnapshot({ attempt: request.attempt, error: errMessage(e) }); });
    return () => { live = false; };
  }, [connectionId, localPath, remotePath, request]);

  useEffect(() => { close.current?.focus(); }, []);

  useEffect(() => {
    if (!jumpToHunk.current || activeStart === undefined || !scroller.current) return;
    const container = scroller.current;
    const element = container.querySelector<HTMLElement>(`[data-compare-row="${activeStart}"]`);
    if (!element) return;
    jumpToHunk.current = false;
    container.scrollTop += element.getBoundingClientRect().top - container.getBoundingClientRect().top - 6;
  }, [activeStart, page, settled]);

  function go(index: number) {
    if (index < 0 || index >= hunks.length) return;
    jumpToHunk.current = true;
    setSelectedHunk(index);
    setActivePage(null);
  }

  function changePage(next: number) {
    jumpToHunk.current = false;
    setActivePage(next);
    if (scroller.current) scroller.current.scrollTop = 0;
  }

  function rerun() {
    setExpanded(new Set());
    setSelectedHunk(0);
    setActivePage(null);
    jumpToHunk.current = true;
    if (scroller.current) scroller.current.scrollTop = 0;
    setRequest((value) => ({ attempt: value.attempt + 1, ignore: ignoreLineEndings }));
  }

  return (
    <section aria-label="파일 비교" className={styles.panel} onKeyDown={(event) => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    }}>
      <header className={styles.heading}>
        <div className={styles.identity}>
          <FileCode2 size={16} aria-hidden />
          <h2>파일 비교</h2><span className={styles.badge}>읽기 전용</span>
        </div>
        <div className={styles.actions}>
          <button type="button" className={styles.button} onClick={onLocalEdit}>로컬 ezedit</button>
          <button type="button" className={styles.button} onClick={onRemoteEdit}>원격 ezedit</button>
          <button ref={close} type="button" className={styles.button} onClick={onClose} title="닫기 · 터미널로 돌아가기">
            <X size={14} aria-hidden /> 닫기
          </button>
        </div>
      </header>
      <div className={styles.tool}>
        <button type="button" className={styles.button} onClick={() => go(selectedHunk - 1)} disabled={busy || selectedHunk === 0}>
          <ArrowUp size={13} aria-hidden /> 이전 변경
        </button>
        <span className={styles.counter} aria-live="polite">{hunks.length ? `${selectedHunk + 1} / ${hunks.length} 변경 구간` : '0 변경 구간'}</span>
        <button type="button" className={styles.button} onClick={() => go(selectedHunk + 1)} disabled={busy || selectedHunk + 1 >= hunks.length}>
          다음 변경 <ArrowDown size={13} aria-hidden />
        </button>
        <div className={styles.options}>
          <label className={styles.checkbox}>
            <input type="checkbox" checked={ignoreLineEndings} onChange={(event) => setIgnoreLineEndings(event.currentTarget.checked)} />
            CRLF/LF 차이 무시
          </label>
          <button type="button" className={styles.button} disabled={busy} onClick={rerun} title="두 파일을 다시 읽어서 비교">
            <RefreshCw size={13} aria-hidden /> 다시 비교
          </button>
        </div>
      </div>
      <div role="table" aria-label="줄 단위 비교 결과" className={styles.table}>
        <div role="rowgroup">
          <div role="row" className={styles.columns}>
            <div role="columnheader"><FileHeading label="로컬 · 기준" path={localPath} meta={result?.left} /></div>
            <div role="columnheader"><FileHeading label="SFTP · 대상" path={remotePath} meta={result?.right} /></div>
          </div>
        </div>
        <div className={styles.scroll} ref={scroller} role="rowgroup" tabIndex={0} aria-label="비교 결과 스크롤 영역">
          {busy && <div className={styles.notice} role="status"><Loader2 size={16} className="animate-spin" aria-hidden /> 두 파일을 읽고 비교하는 중…</div>}
          {failure && <div className={styles.error} role="alert">{failure}</div>}
          {result && <>
            {!hunks.length && <div className={styles.notice} role="status">{result.left.hasBom !== result.right.hasBom ? '본문은 같지만 UTF-8 BOM이 다릅니다.' : '본문에 차이가 없습니다.'}</div>}
            {visibleItems.map(item => item.type === 'row'
              ? <FileDiffRow key={item.index} row={item.row} index={item.index} selected={activeStart === item.index} ignore={request.ignore} localPath={localPath} remotePath={remotePath} />
              : <div role="row" key={item.key} className={styles.foldRow}><div role="cell">
                  <button type="button" className={styles.fold} onClick={() => setExpanded(prev => new Set([...prev, item.key]))}>
                    ⋯ &nbsp; 변경 없는 {item.end - item.start}줄 펼치기
                  </button>
                </div></div>)}
          </>}
        </div>
      </div>
      <footer className={styles.summary}>
        {pages > 1 && <div className={styles.pageControls}>
          <button type="button" className={styles.button} disabled={page === 0} onClick={() => changePage(page - 1)}>이전 페이지</button>
          <span>{page + 1} / {pages} 페이지</span>
          <button type="button" className={styles.button} disabled={page >= pages - 1} onClick={() => changePage(page + 1)}>다음 페이지</button>
        </div>}
        {result && <>
          <span className={styles.add}>+{result.added}줄 추가</span>
          <span className={styles.remove}>−{result.deleted}줄 삭제</span>
          <span>{result.modified}줄 수정</span>
          {!result.inlineDetail && <span>일부 글자 강조 생략 · 줄 단위 비교</span>}
        </>}
        <span>{ignoreLineEndings !== request.ignore ? '옵션 변경됨 · 다시 비교를 눌러 적용' : '파일을 변경하지 않습니다.'}</span>
      </footer>
    </section>
  );
}
