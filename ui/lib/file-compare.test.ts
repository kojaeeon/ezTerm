import { describe, expect, it } from 'vitest';
import { compareHunks, compareItems, comparePageForRow, endingLabel, type CompareRow } from './file-compare';

const row = (kind: CompareRow['kind']): CompareRow => ({ kind, left: null, right: null });

describe('read-only SFTP diff view', () => {
  it('groups adjoining delta types and identifies the next hunk', () => {
    const input = ['equal', 'replace', 'insert', 'equal', 'delete', 'equal'] as const;
    expect(compareHunks(input.map(row))).toEqual([1, 4]);
  });

  it('folds unchanged context without hiding add/delete or misnumbering', () => {
    const rows = [...Array.from({ length: 20 }, () => row('equal')), row('insert')];
    const display = compareItems(rows, new Set());
    expect(display[0]).toEqual({ type: 'fold', start: 0, end: 17, key: '0:20' });
    expect(display[4]).toEqual({ type: 'row', index: 20, row: row('insert') });
    expect(compareItems(rows, new Set(['0:20']))).toHaveLength(21);
  });

  it('maps large diffs to bounded pages without changing row numbers', () => {
    const rows = Array.from({ length: 1_012 }, () => row('replace'));
    const display = compareItems(rows, new Set());
    expect(comparePageForRow(display, 803)).toBe(2);
    expect(comparePageForRow(display, 399)).toBe(0);
  });

  it('labels final newline and mixed endings distinctly', () => {
    expect(endingLabel('none')).toBe('개행 없음');
    expect(endingLabel('mixed')).toBe('혼합 개행');
  });
});
