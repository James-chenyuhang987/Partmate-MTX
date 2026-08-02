import { beforeEach, describe, expect, it } from 'vitest';
import { appendHistory, loadHistory, previousComparable, recurringWeakMeasures } from './history';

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

  it('finds measures that keep going wrong across takes', () => {
    const take = (m: Record<string, number>) => ({
      timestamp: '2026-08-02T10:00:00Z', piece: 'A', part: 'Alto',
      guideLevel: 'full', within50Pct: 70, worstMeasure: null, measures: m,
    });
    appendHistory(take({ 1: 95, 2: 40, 7: 90 }));
    appendHistory(take({ 1: 92, 2: 45, 7: 60 }));  // 第7小节这次也弱
    appendHistory(take({ 1: 98, 2: 55, 7: 88 }));  // 第7小节又好了
    const weak = recurringWeakMeasures(loadHistory(), 'A', 'Alto');
    // 第2小节三次全弱 → 老大难；第7小节只弱一次 → 不算；第1小节从未弱
    expect(weak.map((w) => w.measure)).toEqual([2]);
    expect(weak[0]).toMatchObject({ weakTakes: 3, totalTakes: 3 });
    expect(weak[0].avgScore).toBeCloseTo(47, 0);
  });

  it('needs at least two takes, and does not mix pieces or parts', () => {
    const take = (piece: string, part: string) => ({
      timestamp: '2026-08-02T10:00:00Z', piece, part,
      guideLevel: 'full', within50Pct: 50, worstMeasure: null, measures: { 3: 30 },
    });
    appendHistory(take('A', 'Alto'));
    expect(recurringWeakMeasures(loadHistory(), 'A', 'Alto')).toEqual([]); // 只有一次
    appendHistory(take('A', 'Soprano'));
    appendHistory(take('B', 'Alto'));
    expect(recurringWeakMeasures(loadHistory(), 'A', 'Alto')).toEqual([]); // 不串曲目/声部
    appendHistory(take('A', 'Alto'));
    expect(recurringWeakMeasures(loadHistory(), 'A', 'Alto').map((w) => w.measure)).toEqual([3]);
  });

  it('ignores legacy records without per-measure data', () => {
    appendHistory(rec('A', 'Alto', 60)); // 无 measures 字段
    appendHistory(rec('A', 'Alto', 62));
    expect(recurringWeakMeasures(loadHistory(), 'A', 'Alto')).toEqual([]);
  });

  it('caps at 100 records', () => {
    for (let i = 0; i < 120; i++) appendHistory(rec('A', 'S', i));
    const list = loadHistory();
    expect(list).toHaveLength(100);
    expect(list[0].within50Pct).toBe(20); // 最老的被裁掉
  });
});
