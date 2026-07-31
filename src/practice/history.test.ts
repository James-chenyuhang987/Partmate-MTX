import { beforeEach, describe, expect, it } from 'vitest';
import { appendHistory, loadHistory, previousComparable } from './history';

function rec(piece: string, part: string, pct: number): Parameters<typeof appendHistory>[0] {
  return { timestamp: '2026-07-31T12:00:00Z', piece, part, guideLevel: 'full', within50Pct: pct, worstMeasure: null };
}

describe('practice history', () => {
  beforeEach(() => localStorage.clear());

  it('appends and reloads', () => {
    appendHistory(rec('A', 'Soprano', 60));
    appendHistory(rec('A', 'Soprano', 75));
    expect(loadHistory().map((r) => r.within50Pct)).toEqual([60, 75]);
  });

  it('previousComparable matches same piece+part, most recent', () => {
    appendHistory(rec('A', 'Soprano', 60));
    appendHistory(rec('A', 'Alto', 90));
    appendHistory(rec('A', 'Soprano', 70));
    const list = loadHistory();
    expect(previousComparable(list, 'A', 'Soprano')?.within50Pct).toBe(70);
    expect(previousComparable(list, 'B', 'Soprano')).toBeNull();
  });

  it('caps at 100 records', () => {
    for (let i = 0; i < 120; i++) appendHistory(rec('A', 'S', i));
    const list = loadHistory();
    expect(list).toHaveLength(100);
    expect(list[0].within50Pct).toBe(20); // 最老的被裁掉
  });
});
