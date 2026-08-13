/**
 * 节奏跑酷（游戏模式）——移植 part-mate-flow 的 RhythmRun，判定逻辑抽成纯函数。
 *
 * 它测的是**按键时机**，不是唱歌。所以：
 *   · 只对节奏 / 起唱类问题开放（音准问题按空格测不出来，那种情形老实说没有游戏）
 *   · 游戏分只用于即时反馈与完成度，**不进能力分、不进疗效档案的前后测**
 *     （原型作者自己也在代码注释里写了这一条，是对的）
 *
 * 游戏的价值在于把"数拍子"这件枯燥的事变成可以反复练的动作，
 * 以及给"进入 gate"一个明确的成功/失败瞬间——这是唱歌练不出来的即时反馈。
 */

/** 判定窗口（毫秒）：超出就不算命中这个音符 */
export const HIT_WINDOW_MS = 260;
/** 音符从右侧滑到判定线需要的时间 */
export const TRAVEL_MS = 2200;

export interface GameNote {
  /** 该敲下的时刻（毫秒，相对开始） */
  t: number;
  /** 休止后的重新进入——这一下最关键，判错要单独提示 */
  entry?: boolean;
}

export interface GameChart {
  beatMs: number;
  notes: GameNote[];
  /** 休止区间起点（毫秒），画在轨道上提示"这里不要敲" */
  rests: number[];
}

export interface Hit {
  index: number;
  /** 实际敲下与目标的偏差（毫秒，正=晚） */
  dev: number;
}

export interface GameScore {
  /** 0–100；没敲中任何音符是 0 */
  score: number;
  /** 平均绝对偏差（毫秒）；没有命中为 null */
  maeMs: number | null;
  missed: number;
  passed: boolean;
}

/**
 * 关卡：进入类问题带休止 + 进入 gate，节奏类问题是连续节奏型。
 * 照原型的 buildRhythmChart，速度跟着处方的降速倍率走。
 */
export function buildChart(kind: 'entry' | 'rhythm', beatMs = 600): GameChart {
  if (kind === 'entry') {
    return {
      beatMs,
      notes: [
        { t: 0 }, { t: beatMs }, { t: beatMs * 2 }, { t: beatMs * 3 },
        { t: beatMs * 6, entry: true }, // 空两拍再进——考的就是这一下
        { t: beatMs * 7 }, { t: beatMs * 8 }, { t: beatMs * 9 },
      ],
      rests: [beatMs * 4, beatMs * 5],
    };
  }
  return {
    beatMs,
    notes: [
      { t: 0 }, { t: beatMs }, { t: beatMs * 1.5 }, { t: beatMs * 2 },
      { t: beatMs * 3 }, { t: beatMs * 4 }, { t: beatMs * 4.5 },
      { t: beatMs * 5 }, { t: beatMs * 6 },
    ],
    rests: [],
  };
}

/**
 * 一次敲击落在哪个音符上：窗口内、还没被敲过的、离得最近的那个。
 * @returns 音符下标；窗口内没有可用音符返回 -1（空敲，不罚分也不加分）
 */
export function matchHit(chart: GameChart, timeMs: number, used: number[]): number {
  let best = -1;
  chart.notes.forEach((n, i) => {
    if (used.includes(i)) return;
    if (Math.abs(n.t - timeMs) >= HIT_WINDOW_MS) return;
    if (best < 0 || Math.abs(n.t - timeMs) < Math.abs(chart.notes[best].t - timeMs)) best = i;
  });
  return best;
}

/**
 * 结算。口径照原型：100 − 平均偏差/3 − 漏敲×8，通过线由处方给（默认 80ms）。
 * 这个分**不参与任何能力评估**，只用来告诉玩家这一局怎么样。
 */
export function scoreGame(chart: GameChart, hits: Hit[], passMaeMs = 80): GameScore {
  const missed = chart.notes.length - hits.length;
  if (hits.length === 0) return { score: 0, maeMs: null, missed, passed: false };
  const mae = hits.reduce((sum, h) => sum + Math.abs(h.dev), 0) / hits.length;
  return {
    score: Math.max(0, Math.round(100 - mae / 3 - missed * 8)),
    maeMs: Math.round(mae),
    missed,
    passed: mae <= passMaeMs && missed === 0,
  };
}

/** 单次敲击的即时反馈文字（早/晚/准，进入那一下单独说）。 */
export function hitFeedback(dev: number, isEntry: boolean): { text: string; level: 'good' | 'early' | 'late' } {
  const early = dev < 0;
  const abs = Math.abs(dev);
  if (abs <= 60) return { text: isEntry ? '进入准时！' : '准', level: 'good' };
  const what = isEntry ? '进入' : '';
  return early
    ? { text: `${what}早了 ${Math.round(abs)}ms`, level: 'early' }
    : { text: `${what}晚了 ${Math.round(abs)}ms`, level: 'late' };
}

/** 这类问题有没有游戏模式可选——音准问题按空格测不出来，别假装有。 */
export function gameKindFor(issueKind: string): 'entry' | 'rhythm' | null {
  if (issueKind === 'entry') return 'entry';
  if (issueKind === 'rushing' || issueKind === 'dragging' || issueKind === 'duration_short') return 'rhythm';
  return null;
}
