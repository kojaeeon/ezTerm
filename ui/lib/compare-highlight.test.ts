import { describe, expect, it } from 'vitest';
import { highlightCompareLine } from './compare-highlight';

describe('compare syntax hints', () => {
  it('keeps inline diff boundaries and the exact source', () => {
    const segments = [
      { text: "  WHERE status = '", changed: false },
      { text: '완료', changed: true },
      { text: "' AND id = 9", changed: false },
    ];
    const out = highlightCompareLine(segments, 'dev:/app/Mapper.xml');
    expect(out.map((s) => s.text).join('')).toBe(segments.map((s) => s.text).join(''));
    expect(out.filter((s) => s.changed).map((s) => s.text).join('')).toBe('완료');
    expect(out.find((s) => s.text === 'WHERE')?.tone).toBe('keyword');
    expect(out.find((s) => s.text === '완료')?.tone).toBe('string');
  });
  it('colors XML tags, SQL statements and Java keywords without evaluating markup', () => {
    expect(highlightCompareLine([{ text: '<select id="q">', changed: false }], 'Mapper.XML')[0].tone).toBe('tag');
    expect(highlightCompareLine([{ text: 'SELECT 1', changed: false }], 'C:\\Temp\\test.sql').at(-1)?.tone).toBe('number');
    expect(highlightCompareLine([{ text: 'public void run() {}', changed: false }], 'Example.java')[0].tone).toBe('keyword');
    const dangerous = [{ text: '<script>alert(1)</script>', changed: false }];
    expect(highlightCompareLine(dangerous, 'test.txt')).toBe(dangerous);
  });
  it('skips syntax tokenization for potentially expensive long lines', () => {
    const long = [{ text: 'select '.repeat(650), changed: false }];
    expect(highlightCompareLine(long, 'test.sql')).toBe(long);
  });
});
