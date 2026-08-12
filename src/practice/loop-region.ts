/**
 * 循环区间的收尾判断。
 *
 * 处方练习必须能自己结束：原来循环一律无限回跳，tick 永远走不到"曲终自动停"，
 * 于是处方练完没有反馈、复测又继承了这个循环——闭环卡在这里出不去。
 * 手动设的循环（shift+点击）保持无限，那是用户自己要反复磨的。
 */
export interface LoopRegion {
  from: number;
  to: number;
  /** 还要唱几遍；null = 无限循环（手动循环） */
  repeatsLeft: number | null;
}

/**
 * 到了 beat 这一刻该怎么办。
 * - play：还没到终点，继续
 * - rewind：回到起点再唱一遍（调用方负责把 repeatsLeft 减 1）
 * - finish：最后一遍唱完了，收尾出反馈
 */
export function loopAction(region: LoopRegion, beat: number): 'play' | 'rewind' | 'finish' {
  if (beat < region.to) return 'play';
  if (region.repeatsLeft === null) return 'rewind';
  return region.repeatsLeft > 1 ? 'rewind' : 'finish';
}
