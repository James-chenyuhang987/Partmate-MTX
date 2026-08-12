import { describe, expect, it } from 'vitest';
import { describeNextStep, masteryFor, nextGuideLevel, rangeScore, reviewIntervalDays } from './progression';
import type { TakeRecord } from './history';

function take(measures: Record<string, number>, over: Partial<TakeRecord> = {}): TakeRecord {
  return {
    timestamp: '2026-08-12T00:00:00.000Z',
    piece: '练声曲',
    part: 'Soprano',
    guideLevel: 'full',
    within50Pct: 80,
    worstMeasure: null,
    scoringVersion: 'v3',
    measures,
    ...over,
  };
}

describe('rangeScore', () => {
  it('只平均目标区间内的小节', () => {
    expect(rangeScore({ 1: 90, 3: 60, 4: 80, 9: 10 }, 3, 4)).toBe(70);
  });

  it('这段没唱到就是 null，不拿 0 充数', () => {
    expect(rangeScore({ 1: 90 }, 3, 4)).toBeNull();
    expect(rangeScore(undefined, 3, 4)).toBeNull();
  });
});

describe('masteryFor', () => {
  const where = { piece: '练声曲', part: 'Soprano', fromMeasure: 3, toMeasure: 4, scoringVersion: 'v3' };

  it('新一遍权重更大（进步中的人掌握度要跟上）', () => {
    const rising = masteryFor([take({ 3: 40 }), take({ 3: 80 })], where) as number;
    expect(rising).toBeGreaterThan(40 + (80 - 40) * 0.3); // 明显偏向新成绩
    expect(rising).toBeLessThan(80); // 但不无视历史
  });

  it('跨口径的旧记录不参与（分数含义不同）', () => {
    expect(masteryFor([take({ 3: 90 }, { scoringVersion: 'v2' })], where)).toBeNull();
  });

  it('别人的声部、别的曲子不算进来', () => {
    expect(masteryFor([take({ 3: 90 }, { part: 'Alto' })], where)).toBeNull();
    expect(masteryFor([], where)).toBeNull();
  });
});

describe('nextGuideLevel（引导渐撤）', () => {
  it('掌握度够了才降档', () => {
    expect(nextGuideLevel({ current: 'full', mastery: 60, passed: true })).toBe('full');
    expect(nextGuideLevel({ current: 'full', mastery: 75, passed: true })).toBe('weak');
    expect(nextGuideLevel({ current: 'weak', mastery: 75, passed: true })).toBe('weak');
    expect(nextGuideLevel({ current: 'weak', mastery: 90, passed: true })).toBe('none');
  });

  it('没通过就退回去——撤引导撤早了练的是挫败感', () => {
    expect(nextGuideLevel({ current: 'none', mastery: 90, passed: false })).toBe('weak');
    expect(nextGuideLevel({ current: 'weak', mastery: 90, passed: false })).toBe('full');
    expect(nextGuideLevel({ current: 'full', mastery: 90, passed: false })).toBe('full');
  });
});

describe('reviewIntervalDays', () => {
  it('无引导没过 → 明天就回来', () => {
    expect(reviewIntervalDays({ mastery: 90, unguidedPassed: false, successfulRetests: 5 })).toBe(1);
  });

  it('掌握度越低复习越密', () => {
    expect(reviewIntervalDays({ mastery: 50, successfulRetests: 0 })).toBe(1);
    expect(reviewIntervalDays({ mastery: 70, successfulRetests: 0 })).toBe(2);
    expect(reviewIntervalDays({ mastery: 80, successfulRetests: 0 })).toBe(4);
  });

  it('无引导连续通过 3 次才拉到两周', () => {
    expect(reviewIntervalDays({ mastery: 90, unguidedPassed: true, successfulRetests: 1 })).toBe(7);
    expect(reviewIntervalDays({ mastery: 90, unguidedPassed: true, successfulRetests: 3 })).toBe(14);
  });
});

describe('describeNextStep', () => {
  it('没有可判据（这段没唱到）就不给建议', () => {
    expect(describeNextStep({ mastery: null, current: 'full', passed: true, successfulRetests: 0 })).toBeNull();
  });

  it('说清换哪档、隔几天、当前掌握度', () => {
    const text = describeNextStep({ mastery: 75, current: 'full', passed: true, successfulRetests: 0 }) as string;
    expect(text).toContain('全引导 → 弱引导');
    expect(text).toContain('4 天后'); // 掌握度 75 落在 75–85 这一档
    expect(text).toContain('75');
  });

  it('掌握度不够时说继续用当前档练', () => {
    expect(describeNextStep({ mastery: 55, current: 'full', passed: true, successfulRetests: 0 }))
      .toContain('继续用全引导练');
  });
});
