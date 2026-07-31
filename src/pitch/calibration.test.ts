import { describe, expect, it } from 'vitest';
import { estimateLatencyMs } from './calibration';

const clicks = [0, 0.6, 1.2, 1.8, 2.4, 3.0, 3.6, 4.2];

describe('estimateLatencyMs', () => {
  it('estimates median offset from claps lagging each click', () => {
    const claps = clicks.map((c) => c + 0.15); // 150ms 环路延迟
    expect(estimateLatencyMs(clicks, claps)).toBeCloseTo(150, 0);
  });

  it('drops warmup claps and outliers', () => {
    const claps = [
      clicks[0] + 0.4,  // 热身，偏得离谱
      clicks[1] + 0.3,  // 热身
      ...clicks.slice(2).map((c) => c + 0.12),
      clicks[5] + 0.9,  // 超窗口，剔除（匹配到下一拍后 offset=0.3 → 但作为额外样本无碍中位数）
    ];
    const result = estimateLatencyMs(clicks, claps);
    expect(result).not.toBeNull();
    expect(result as number).toBeGreaterThan(100);
    expect(result as number).toBeLessThan(200);
  });

  it('returns null when too few valid claps', () => {
    expect(estimateLatencyMs(clicks, [clicks[0] + 0.1, clicks[1] + 0.1])).toBeNull();
  });

  it('never returns negative latency', () => {
    const claps = clicks.map((c) => c - 0.05); // 全体抢拍
    const result = estimateLatencyMs(clicks, claps);
    expect(result === null || result >= 0).toBe(true);
  });
});
