/**
 * 和声编排（harmony pipeline 的 plan.json）→ 可读摘要。
 *
 * plan.json 是 planner 的全部输出：每个声部一串音段 {start,end 采样, semitones, lead_midi, t 秒}。
 * 它比音频更能说明"编排对不对"——README 里那张自检表看的就是这两个量：
 *   音程分布（H1 该在 +3/+4、H2 在 −3/−4、H3 在 −8/−9）
 *   覆盖率（主歌不唱、副歌才进——机械模式做不到的就是这个）
 * 所以工坊页面把这两项直接摆出来，不用下载 JSON 自己看。
 */

export interface PlanNote {
  start: number;
  end: number;
  semitones: number;
  lead_midi?: number;
  t?: number;
}

export interface PlanVoice {
  name: string;
  notes: PlanNote[];
}

export interface VoiceSummary {
  name: string;
  /** 唱了多少时间占全曲比例 0–1 */
  coverage: number;
  /** 发声总时长（秒） */
  voicedSec: number;
  /** 音程分布：半音数 → 该音程唱了多少秒，按时长降序 */
  intervals: { semitones: number; seconds: number }[];
  /** 时间轴片段（秒），画条形图用 */
  segments: { from: number; to: number; semitones: number }[];
}

/** 采样数 → 秒。plan.json 用采样计时，采样率由调用方给（pipeline 默认 44100）。 */
const toSec = (samples: number, sampleRate: number): number => samples / sampleRate;

/**
 * 汇总一份编排。
 * @param totalSec 全曲时长（算覆盖率的分母）；给 0 或不给就用编排自身的最晚时刻
 */
export function summarizePlan(
  plan: PlanVoice[],
  totalSec = 0,
  sampleRate = 44100,
): { voices: VoiceSummary[]; totalSec: number } {
  let latest = 0;
  for (const v of plan) {
    for (const n of v.notes) latest = Math.max(latest, toSec(n.end, sampleRate));
  }
  const span = totalSec > 0 ? totalSec : latest;

  const voices = plan.map((v) => {
    const segments = v.notes
      .map((n) => ({
        from: toSec(n.start, sampleRate),
        to: toSec(n.end, sampleRate),
        semitones: n.semitones,
      }))
      .sort((a, b) => a.from - b.from);

    const voicedSec = segments.reduce((sum, s) => sum + Math.max(0, s.to - s.from), 0);
    const byInterval = new Map<number, number>();
    for (const s of segments) {
      byInterval.set(s.semitones, (byInterval.get(s.semitones) ?? 0) + Math.max(0, s.to - s.from));
    }
    return {
      name: v.name,
      coverage: span > 0 ? Math.min(1, voicedSec / span) : 0,
      voicedSec: Math.round(voicedSec * 10) / 10,
      intervals: [...byInterval.entries()]
        .map(([semitones, seconds]) => ({ semitones, seconds: Math.round(seconds * 10) / 10 }))
        .sort((a, b) => b.seconds - a.seconds),
      segments,
    };
  });

  return { voices, totalSec: span };
}

/** 半音数 → 音乐里的叫法（+4 = 大三度上方…）。看得懂比看数字快。 */
export function intervalName(semitones: number): string {
  const NAMES: Record<number, string> = {
    1: '小二度', 2: '大二度', 3: '小三度', 4: '大三度', 5: '纯四度',
    6: '增四度', 7: '纯五度', 8: '小六度', 9: '大六度', 10: '小七度',
    11: '大七度', 12: '八度',
  };
  const abs = Math.abs(semitones);
  const name = NAMES[abs] ?? `${abs} 半音`;
  if (semitones === 0) return '同音';
  return `${name}${semitones > 0 ? '上' : '下'}`;
}
