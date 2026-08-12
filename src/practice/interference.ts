/**
 * 动态干扰声部——移植 part-mate-flow 的 generateInterference。
 *
 * 对抗练习原来只是把邻近声部调大，但它唱的是对的，所以"顶住不被带跑"这件事
 * 其实没被真正考验。这里让干扰声部每两小节故意唱错一个音（±1~2 半音），
 * 逼你用自己的内心听觉顶住——这是合唱里最难的一关。
 *
 * 两条硬约束：
 *   1. 绝不动自己声部——那是判分的参考，改了就是在错的答案上打分；
 *   2. 改过的音要同时喂给"被带跑"检测，否则你贴上去的是实际听到的错音，
 *      检测却拿谱面原音比，会判成"你自己跑调"。
 */
import type { NoteModel } from '../vendor/sing-attune/score-model';

/** 干扰音偏移量候选（半音）：小二度和大二度，最容易把人带走的距离 */
const SHIFTS = [-2, -1, 1, 2];

export interface InterferenceNote extends NoteModel {
  /** 这个音被故意改错了 */
  wrong?: boolean;
}

/**
 * 把某个声部的音符改造成"偶尔唱错"的版本，其余声部原样返回。
 *
 * @param notes 全谱音符
 * @param part 要动的声部（必须不是自己的声部，调用方保证）
 * @param beatsPerMeasure 拍号分母无关，按每小节拍数分窗
 * @param pick 取 [0,1) 随机数；测试注入确定性序列
 */
export function withInterference(
  notes: NoteModel[],
  part: string,
  beatsPerMeasure = 4,
  pick: () => number = Math.random,
): InterferenceNote[] {
  const windowBeats = beatsPerMeasure * 2; // 每两小节错一个
  const byWindow = new Map<number, number[]>();
  notes.forEach((n, i) => {
    if (n.part !== part) return;
    const w = Math.floor(n.beat_start / windowBeats);
    const list = byWindow.get(w);
    if (list) list.push(i);
    else byWindow.set(w, [i]);
  });

  const out: InterferenceNote[] = notes.map((n) => ({ ...n }));
  for (const idxs of byWindow.values()) {
    const target = idxs[Math.min(idxs.length - 1, Math.floor(pick() * idxs.length))];
    const shift = SHIFTS[Math.min(SHIFTS.length - 1, Math.floor(pick() * SHIFTS.length))];
    out[target] = { ...out[target], midi: out[target].midi + shift, wrong: true };
  }
  return out;
}

/** 改错了几个音（状态提示用）。 */
export function countWrong(notes: InterferenceNote[]): number {
  return notes.filter((n) => n.wrong).length;
}
