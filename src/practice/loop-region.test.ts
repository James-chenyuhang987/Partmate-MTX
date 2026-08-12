import { describe, expect, it } from 'vitest';
import { loopAction, type LoopRegion } from './loop-region';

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

  it('设 3 遍就正好唱 3 遍收尾（照 main.ts 的递减方式跑一遍，防 off-by-one）', () => {
    const region = rx(3);
    let passes = 0;
    for (let guard = 0; guard < 20; guard++) {
      const action = loopAction(region, region.to); // 每次都唱到终点
      if (action === 'finish') { passes++; break; }
      passes++;
      if (region.repeatsLeft !== null) region.repeatsLeft -= 1; // main.ts 里的同一步
    }
    expect(passes).toBe(3);
    expect(region.repeatsLeft).toBe(1); // 最后一遍不再递减，收尾即止
  });
});
