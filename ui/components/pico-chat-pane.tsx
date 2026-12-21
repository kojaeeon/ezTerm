'use client';
import { useEffect, useRef, useState } from 'react';
import { open as pickFile } from '@tauri-apps/plugin-dialog';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { Copy, Play, Settings2, X } from 'lucide-react';
import { api, errMessage } from '@/lib/tauri';
import { useTabs } from '@/lib/tabs-store';
import { answerParts, highlightTokens, MODEL_ID, originFor, questionPayload, QUESTION_MAX,
  runnableDiagnostic, sameOrigin, type ChatAttachment, type ChatOrigin, type PicoSettings } from '@/lib/pico-chat';
import { ResizeHandle } from './resize-handle';

const SETTINGS = 'ezterm.picoChat.settings';
const WIDTH = 'ezterm.picoChat.width';
const MIN_WIDTH = 285;
const MAX_WIDTH = 670;
const DEFAULT_WIDTH = 390;
const button = 'rounded border border-border px-2 py-1 hover:bg-surface2 focus-ring disabled:opacity-40';
const input = 'min-w-0 w-full rounded border border-border bg-bg p-1.5 focus-ring';
const tokenColor: Record<string,string> = {
  string: 'text-emerald-500', number: 'text-amber-500', keyword: 'text-sky-500 font-medium', comment: 'text-muted',
};

function loadSettings(): PicoSettings {
  const defaults = { executable: '', port: 'COM4', model: '' };
  try {
    const data = JSON.parse(localStorage.getItem(SETTINGS) ?? '{}');
    return {
      executable: typeof data?.executable === 'string' ? data.executable : defaults.executable,
      port: typeof data?.port === 'string' ? data.port : defaults.port,
      model: typeof data?.model === 'string' ? data.model : defaults.model,
    };
  } catch { return defaults; }
}

function currentOrigin() {
  const state = useTabs.getState();
  return originFor(state.tabs.find(t => t.tabId === state.activeId));
}

interface Turn {
  id: number;
  question: string;
  attachmentLabel?: string;
  origin: ChatOrigin | null;
  response?: string;
  error?: string;
}

export function PicoChatPane({ visible, attachment, clearAttachment, close }: {
  visible: boolean;
  attachment: ChatAttachment | null;
  clearAttachment: (expected?: ChatAttachment) => void;
  close: () => void;
}) {
  const [settings, setSettings] = useState(loadSettings);
  const [showSettings, setShowSettings] = useState(() => !loadSettings().executable);
  const [models, setModels] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState('');
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [runBusy, setRunBusy] = useState(false);
  const linkBusy = useRef(false);
  const executeBusy = useRef(false);
  const mounted = useRef(false);
  const nextId = useRef(1);
  const scroll = useRef<HTMLDivElement>(null);
  const [review, setReview] = useState<{ origin: ChatOrigin; command: string } | null>(null);
  const [output, setOutput] = useState<{ label: string; text: string } | null>(null);
  const tab = useTabs(s => s.tabs.find(t => t.tabId === s.activeId));
  const active = originFor(tab);
  const [width, setWidth] = useState(() => {
    try {
      const w = Number(localStorage.getItem(WIDTH));
      return w >= MIN_WIDTH && w <= MAX_WIDTH ? w : DEFAULT_WIDTH;
    } catch { return DEFAULT_WIDTH; }
  });

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (visible) scroll.current?.scrollTo({top: scroll.current.scrollHeight}); }, [turns, output, visible]);
  useEffect(() => {
    if (!review) return;
    const unsubscribe = useTabs.subscribe(() => {
      if (!sameOrigin(review.origin, currentOrigin())) setReview(null);
    });
    const dismiss = (e: KeyboardEvent) => { if (e.key === 'Escape') setReview(null); };
    window.addEventListener('keydown', dismiss);
    return () => { unsubscribe(); window.removeEventListener('keydown', dismiss); };
  }, [review]);

  function update(fields: Partial<PicoSettings>) {
    const next = {...settings, ...fields};
    setSettings(next);
    try { localStorage.setItem(SETTINGS, JSON.stringify(next)); } catch { /* UI can still use current settings */ }
    if (fields.executable !== undefined || fields.port !== undefined) { setReady(false); setModels([]); }
  }
  const connectionConfigured = !!settings.executable && /^COM[1-9]\d{0,3}$/i.test(settings.port);

  async function connect(operation: 'ai-check' | 'ai-models') {
    if (linkBusy.current || !connectionConfigured) return;
    linkBusy.current = true;
    setBusy(true);
    setStatus(operation === 'ai-check' ? 'Pi 연결 확인 중…' : '모델 불러오는 중…');
    try {
      const result = await api.picoChatRequest(settings.executable.trim(), settings.port.toUpperCase(), operation);
      if (!mounted.current) return;
      if (operation === 'ai-check') {
        setReady(true);
        setStatus('PC → Pico → Pi AI 연결 확인됨');
      } else {
        const ids: string[] = Array.isArray(result.models)
          ? result.models.map((x: unknown) => typeof x === 'object' && x !== null && 'id' in x ? x.id : null)
            .filter((id): id is string => typeof id === 'string' && id.length <= 160 && MODEL_ID.test(id))
          : [];
        if (!ids.length) throw new Error('Pi에서 사용할 모델을 찾지 못했습니다.');
        const unique = Array.from(new Set(ids)).slice(0, 4096);
        setModels(unique);
        if (!unique.includes(settings.model)) update({model: unique[0]});
        setReady(true);
        setStatus(`모델 ${unique.length}개를 불러왔어요.`);
      }
    } catch (error) {
      if (mounted.current) { setReady(false); setStatus(errMessage(error)); }
    } finally {
      linkBusy.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function send() {
    if (linkBusy.current || !connectionConfigured || !MODEL_ID.test(settings.model) || !question.trim()) return;
    const clean = question.trim();
    const goal = questionPayload(clean, attachment);
    if (clean.length > QUESTION_MAX || [...goal].length > 20_000) {
      setStatus('질문 또는 첨부가 너무 큽니다. 내용을 줄여주세요.');
      return;
    }
    linkBusy.current = true;
    setBusy(true);
    setStatus('PicoLink 답변 기다리는 중…');
    const id = nextId.current++;
    const origin = attachment?.origin ?? currentOrigin();
    const label = attachment && `${attachment.origin.name} · ${attachment.text.split('\n').length}줄`;
    setTurns(all => [...all.slice(-19), {id, question: clean, origin, attachmentLabel: label || undefined}]);
    setQuestion('');
    if (attachment) clearAttachment(attachment);
    try {
      const result = await api.picoChatRequest(settings.executable.trim(), settings.port.toUpperCase(), 'ai-ask', goal, settings.model);
      if (!mounted.current) return;
      if (typeof result.text !== 'string' || !result.text.trim()) throw new Error('Pi에서 답변을 받지 못했습니다.');
      setTurns(all => all.map(t => t.id === id ? {...t, response: result.text} : t));
      setReady(true);
      setStatus('');
    } catch (error) {
      if (mounted.current) {
        setTurns(all => all.map(t => t.id === id ? {...t, error: errMessage(error)} : t));
        setStatus('');
        setQuestion(current => current || clean);
      }
    } finally {
      linkBusy.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function doCopy(code: string) {
    try { await writeText(code); setStatus('코드만 복사했어요.'); }
    catch { setStatus('클립보드에 복사하지 못했습니다.'); }
  }

  async function run() {
    if (!review || executeBusy.current) return;
    setReview(null);
    if (!sameOrigin(review.origin, currentOrigin())) {
      setStatus('터미널 탭이나 연결이 바뀌어 실행하지 않았어요.');
      return;
    }
    executeBusy.current = true;
    setRunBusy(true);
    try {
      const result = await api.picoChatDiagnostic(review.origin.connectionId, review.command);
      if (!mounted.current) return;
      setOutput({label: `${review.origin.name} · ${review.command} · 종료 코드 ${result.status ?? '미확인'}`,
        text: (result.text || '(출력 없음)') + (result.truncated ? '\n[출력 일부 생략]' : '')});
    } catch (error) {
      if (mounted.current) setStatus(errMessage(error));
    } finally {
      executeBusy.current = false;
      if (mounted.current) setRunBusy(false);
    }
  }

  return <aside aria-label="AI Chat" hidden={!visible}
    className={`relative min-h-0 shrink-0 border-l border-border bg-surface text-xs ${visible ? 'flex flex-col' : 'hidden'}`}
    style={{width: `min(${width}px, 52vw)`}}>
    {visible && <ResizeHandle side="left" width={width} min={MIN_WIDTH} max={MAX_WIDTH} defaultWidth={DEFAULT_WIDTH}
      reserve={260} label="AI Chat 너비 조절" onChange={setWidth}
      onChangeEnd={w => { try { localStorage.setItem(WIDTH, String(w)); } catch { /* optional */ } }} />}
    <header className="flex items-center gap-2 border-b border-border px-3 py-2.5">
      <h2 className="font-semibold text-sm">AI Chat</h2>
      <span className={`truncate ${ready ? 'text-accent' : 'text-muted'}`}>PicoLink · {ready ? 'Pi 확인됨' : '미확인'}</span>
      <button type="button" className={`ml-auto ${button}`} aria-label="PicoLink 설정" aria-expanded={showSettings}
        onClick={() => setShowSettings(!showSettings)}><Settings2 size={13} /></button>
      <button type="button" className={button} aria-label="AI Chat 닫기" onClick={() => { setReview(null); close(); }}><X size={13} /></button>
    </header>
    <div className="border-b border-border px-3 py-2">
      <div className="truncate" title={active?.address}>현재 터미널 탭: <strong>{active?.name ?? '없음'}</strong></div>
      <p className="mt-1 text-muted">PicoLink → Pi의 AI 모델. OpenRouter 등 외부 모델이면 입력이 외부로 전송됩니다.</p>
    </div>
    {showSettings && <section className="space-y-2 border-b border-border px-3 py-2" aria-label="PicoLink 연결 설정">
      <div className="flex gap-1">
        <input className={input} aria-label="PicoLink EXE 경로" placeholder="C:\Tools\pico-link.exe" value={settings.executable} disabled={busy}
          onChange={e => update({executable:e.currentTarget.value})} />
        <button type="button" className={`shrink-0 ${button}`} disabled={busy} onClick={async () => {
          try {
            const path = await pickFile({ multiple:false, filters:[{name:'PicoLink EXE', extensions:['exe']}] });
            if (typeof path === 'string') update({executable:path});
          } catch { setStatus('파일 선택을 열 수 없습니다. 경로를 직접 입력하세요.'); }
        }}>찾기</button>
      </div>
      <div className="flex gap-1">
        <input className={`${input} w-20!`} value={settings.port} aria-label="데이터 COM 포트" placeholder="COM4" disabled={busy}
          onChange={e => update({port:e.currentTarget.value.toUpperCase()})} />
        <button type="button" className={`shrink-0 ${button}`} onClick={() => void connect('ai-check')} disabled={busy || !connectionConfigured}>연결 확인</button>
        <button type="button" className={`shrink-0 ${button}`} onClick={() => void connect('ai-models')} disabled={busy || !connectionConfigured}>모델 불러오기</button>
      </div>
      <input className={input} aria-label="모델 ID" placeholder="provider/model" value={settings.model}
        disabled={busy} list="pico-chat-models" onChange={e => update({model:e.currentTarget.value})} />
      <datalist id="pico-chat-models">{models.map(id => <option key={id} value={id} />)}</datalist>
    </section>}
    {!showSettings && settings.model && <div className="truncate border-b border-border px-3 py-1 text-muted" title={settings.model}>모델: {settings.model}</div>}
    <div ref={scroll} className="min-h-0 flex-1 space-y-3 overflow-auto p-3" aria-label="AI 대화">
      {!turns.length && <p className="text-muted">터미널 출력을 드래그한 뒤 우클릭 → AI Chat에 첨부. 첨부 없이 질문할 수도 있어요.</p>}
      {turns.map(turn => <article key={turn.id} className="space-y-2">
        <div className="rounded bg-surface2 px-2.5 py-2">
          <h3 className="mb-1 font-semibold">내 질문</h3>
          <p className="whitespace-pre-wrap break-words">{turn.question}</p>
          {turn.attachmentLabel && <div className="mt-1 text-muted">첨부 출처: {turn.attachmentLabel}</div>}
        </div>
        {turn.error && <p className="text-danger" role="status">{turn.error}</p>}
        {turn.response && <div className="space-y-2 px-1">
          <h3 className="font-semibold">AI 답변</h3>
          {answerParts(turn.response).map((part, i) => {
            if (part.kind === 'text') return <p key={i} className="whitespace-pre-wrap break-words">{part.text}</p>;
            const command = turn.origin && runnableDiagnostic(part.lang, part.text, turn.origin.shell);
            return <div key={i} className="overflow-hidden rounded border border-border bg-bg">
              <div className="flex flex-wrap items-center gap-1 border-b border-border bg-surface2 px-2 py-1">
                <span className="mr-auto text-muted">{part.lang || 'code'}</span>
                <button type="button" className={`inline-flex items-center gap-1 ${button}`} onClick={() => void doCopy(part.text)}><Copy size={12} /> 복사</button>
                {command && turn.origin && <button type="button" className={`inline-flex items-center gap-1 ${button}`}
                  title="원래 터미널 탭에서 읽기 전용 진단 명령 실행" disabled={runBusy || !sameOrigin(turn.origin, active)}
                  onClick={() => { if (turn.origin && sameOrigin(turn.origin, currentOrigin())) setReview({origin:turn.origin, command}); }}>
                  <Play size={12} /> 바로 실행
                </button>}
              </div>
              <pre className="overflow-x-auto p-2"><code>{highlightTokens(part.text, part.lang).map((token, j) =>
                <span className={tokenColor[token.kind]} key={j}>{token.text}</span>)}</code></pre>
            </div>;
          })}
        </div>}
      </article>)}
      {output && <div className="rounded border border-border bg-bg p-2">
        <div className="break-words text-muted">조회 결과: {output.label}</div>
        <pre className="mt-1 max-h-52 overflow-auto whitespace-pre-wrap break-words">{output.text}</pre>
      </div>}
    </div>
    <div className="space-y-2 border-t border-border p-2">
      {attachment && <div key={attachment.text} className="rounded border border-border p-1.5">
        <div className="flex items-center justify-between gap-1">
          <span className="truncate" title={attachment.origin.address}>첨부: {attachment.origin.name} · {attachment.text.split('\n').length}줄</span>
          <button type="button" className={button} aria-label="첨부 제거" onClick={() => clearAttachment(attachment)}><X size={12} /></button>
        </div>
        <details className="mt-1"><summary className="cursor-pointer text-accent">전송할 로그 미리보기</summary>
          <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words">{attachment.text}</pre>
          <div className="mt-1 text-muted">민감정보가 있으면 첨부를 제거하고 필요한 부분만 다시 선택하세요.</div>
        </details>
      </div>}
      <div className="flex items-end gap-1">
        <textarea rows={3} className={`${input} resize-y`} aria-label="AI 질문" placeholder="질문 입력…" maxLength={QUESTION_MAX} value={question}
          onChange={e => setQuestion(e.currentTarget.value)} />
        <button type="button" className={`shrink-0 ${button}`} onClick={() => void send()}
          disabled={busy || !connectionConfigured || !MODEL_ID.test(settings.model) || !question.trim()}>보내기</button>
      </div>
      {status && <p className="break-words text-muted" role="status">{status}</p>}
    </div>
    {review && visible && <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="pico-run-title"
      onMouseDown={e => { if (e.target === e.currentTarget) setReview(null); }}>
      <div className="w-full max-w-md rounded border border-border bg-surface p-4 shadow-dialog">
        <h3 id="pico-run-title" className="mb-2 font-semibold">선택한 탭에서 조회 명령 실행</h3>
        <p className="break-words">대상: <strong>{review.origin.name}</strong> ({review.origin.address})</p>
        <pre className="my-2 overflow-auto rounded bg-bg p-2">{review.command}</pre>
        <p className="text-muted">{review.origin.shell === 'ssh' ? '이 SSH 연결의 별도 채널에서 실행해요.' : '이 PC의 별도 로컬 프로세스에서 실행해요.'} 현재 터미널의 작업 폴더나 입력 상태를 사용하지 않아요.</p>
        <div className="mt-3 flex justify-end gap-2">
          <button type="button" autoFocus className={button} onClick={() => setReview(null)}>취소</button>
          <button type="button" className={`${button} text-accent`} onClick={() => void run()}>실행</button>
        </div>
      </div>
    </div>}
  </aside>;
}
