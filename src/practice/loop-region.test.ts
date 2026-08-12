import { describe, expect, it } from 'vitest';
import { loopAction, type LoopRegion } from './loop-region';
import { SCORING } from '../scoring/dictionary';

const rx = (repeatsLeft: number | null): LoopRegion => ({ from: 8, to: 16, repeatsLeft });

describe('loopAction', () => {
  it('没到终点就继续唱', () => {
    expect(loopAction(rx(3), 8)).toBe('play');
    expect(loopAction(rx(3), 15.99)).toBe('play');
  });

  it('处方循环：唱够遍数就收尾（不再无限回跳）', () => {
    expect(loopAction(rx(3), 16)).toBe('rewind');
    expect(loopAction(rx(2), 16)).toBe('rewind');
    expect(loopAction(rx(1), 16)).toBe('finish'); // 最后一遍
  });

  it('手动循环（repeatsLeft=null）保持无限', () => {
    expect(loopAction(rx(null), 16)).toBe('rewind');
    expect(loopAction(rx(null), 999)).toBe('rewind');
  });

  it('超出终点很多（掉帧/卡顿）也照样收尾，不会漏判', () => {
    expect(loopAction(rx(1), 40)).toBe('finish');
  });

  /** 照 main.ts 里 tick 的递减方式跑完整个循环，返回实际唱了几遍。 */
  function countPasses(repeats: number): number {
    const region = rx(repeats);
    for (let passes = 1; passes <= 20; passes++) {
      if (loopAction(region, region.to) === 'finish') return passes;
      if (region.repeatsLeft !== null) region.repeatsLeft -= 1; // main.ts 里的同一步
    }
    return -1; // 收不了尾 = 死循环，本来的 bug
  }

  it('设 N 遍就正好唱 N 遍收尾（防 off-by-one）', () => {
    expect(countPasses(1)).toBe(1);
    expect(countPasses(3)).toBe(3);
  });

  it('上线配置就是唱一遍给反馈', () => {
    expect(countPasses(SCORING.prescription.loopRepeats)).toBe(1);
  });
});
