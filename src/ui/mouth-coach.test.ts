import { describe, expect, it } from 'vitest';
import { judgeOpenness, targetOpenness } from './mouth-coach';

describe('targetOpenness', () => {
  it('音区越高目标张口度越大', () => {
    expect(targetOpenness(60, 60, 72)).toBeCloseTo(0.3, 5);
    expect(targetOpenness(72, 60, 72)).toBeCloseTo(0.85, 5);
    expect(targetOpenness(66, 60, 72)).toBeCloseTo(0.575, 5);
  });

  it('超出音域也夹在区间内', () => {
    expect(targetOpenness(40, 60, 72)).toBeCloseTo(0.3, 5);
    expect(targetOpenness(99, 60, 72)).toBeCloseTo(0.85, 5);
  });

  it('音域退化（上下界相同）时给中性值，不除以 0', () => {
    expect(targetOpenness(60, 60, 60)).toBe(0.35);
    expect(Number.isFinite(targetOpenness(60, 72, 60))).toBe(true);
  });
});

describe('judgeOpenness', () => {
  it('差得不多算合适', () => {
    expect(judgeOpenness(0.5, 0.5).level).toBe('ok');
    expect(judgeOpenness(0.35, 0.5).level).toBe('ok'); // -0.15 还在容差内
    expect(judgeOpenness(0.7, 0.5).level).toBe('ok'); // +0.20 也在
  });

  it('开得太小 → 提示张开', () => {
    expect(judgeOpenness(0.3, 0.5).level).toBe('low');
  });

  it('开得过大 → 提示放松', () => {
    expect(judgeOpenness(0.75, 0.5).level).toBe('high');
  });
});
