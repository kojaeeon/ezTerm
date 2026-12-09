type Tone = 'keyword' | 'string' | 'tag' | 'comment' | 'number';
type Segment = { text: string; changed: boolean };
export type ColoredSegment = Segment & { tone?: Tone };
interface Token { start: number; end: number; tone: Tone }

const sqlWords = new Set(
  'ADD ALL ALTER AND AS ASC BETWEEN BY CASE CAST COALESCE COUNT CREATE CROSS DATE DELETE DESC DISTINCT DROP ELSE END EXISTS FETCH FOR FROM FULL GROUP HAVING IN INNER INSERT INTO IS JOIN LEFT LIKE LIMIT MERGE NOT NULL OFFSET ON OR ORDER OUTER OVER PARTITION RIGHT ROW ROWS SELECT SET TABLE THEN UNION UPDATE USING VALUES WHEN WHERE WITH'.split(' '),
);
const javaWords = new Set(
  'abstract assert boolean break byte case catch char class const continue default do double else enum extends false final finally float for goto if implements import instanceof int interface long native new null package private protected public record return sealed short static super switch synchronized this throw throws transient true try var void volatile while yield'.split(' '),
);
const sql = /--.*|\/\*.*|(?:'(?:''|[^'])*'|"(?:[^"]|"")*")|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b/g;
const xml = /<!--.*|<\/?[A-Za-z_:][A-Za-z0-9_:.-]*|\/?>|--.*|\/\*.*|(?:'(?:''|[^'])*'|"(?:[^"]|"")*")|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b/g;
const java = /\/\/.*|\/\*.*|(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b/g;
const maxColoredChars = 4096;

function tokens(source: string, language: string): Token[] {
  const pattern = language === 'sql' ? sql : language === 'xml' ? xml : java;
  const result: Token[] = [];
  for (const match of source.matchAll(pattern)) {
    const word = match[0];
    const start = match.index;
    let tone: Tone | null = null;
    if (/^(?:--|\/\/|\/\*|<!--)/.test(word)) tone = 'comment';
    else if (language === 'xml' && /^(?:<|\/?>)/.test(word)) tone = 'tag';
    else if (word.startsWith('"') || word.startsWith("'")) tone = 'string';
    else if (/^\d/.test(word)) tone = 'number';
    else if (language === 'java' ? javaWords.has(word) : sqlWords.has(word.toUpperCase())) tone = 'keyword';
    if (tone) result.push({ start, end: start + word.length, tone });
  }
  return result;
}

/** Small, line-local syntax hints for the read-only compare UI; no grammar/runtime download.
 * Keep original characters and all Rust diff boundaries exactly as returned. */
export function highlightCompareLine(segments: readonly Segment[], path: string): readonly ColoredSegment[] {
  const ext = /\.(sql|xml|java)$/i.exec(path)?.[1]?.toLowerCase();
  if (!ext || segments.reduce((length, s) => length + s.text.length, 0) > maxColoredChars) return segments;
  const colored = tokens(segments.map((segment) => segment.text).join(''), ext);
  if (colored.length === 0) return segments;
  const spans: ColoredSegment[] = [];
  let base = 0;
  let next = 0;
  for (const segment of segments) {
    let i = 0;
    while (i < segment.text.length) {
      const index = base + i;
      while (next < colored.length && colored[next].end <= index) next++;
      const token = colored[next];
      const inside = token && token.start <= index;
      const boundary = token ? (inside ? token.end : token.start) - base : segment.text.length;
      const end = Math.min(boundary, segment.text.length);
      spans.push({ text: segment.text.slice(i, end), changed: segment.changed, tone: inside ? token.tone : undefined });
      i = end;
    }
    base += segment.text.length;
  }
  return spans;
}
