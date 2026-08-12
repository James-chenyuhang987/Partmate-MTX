/**
 * 音准问题的**形态**诊断：不只问"偏了多少"，而是问"怎么偏的"。
 *
 * 为什么要这一层：实际使用中处方几乎只出「降速巩固」——因为起唱要有休止后进入
 * 点、被带跑要真被别人带、音区疲劳要唱到高音区、节奏要有真麦特征帧，这些条件
 * 一遍里常常一个都不满足，最后只剩音准那条兜底规则。可"音准不好"有完全不同的
 * 成因，练法也完全不同：
 *
 *   整句一致偏低    → 参考音没建立起来（或八度/调性搞错）→ 锚点校准，不是降速
 *   只在大跳处偏    → 音程感问题 → 拆骨干音练，降速没用
 *   同一个音晃来晃去 → 长音支撑问题 → 保持练习
 *
 * 这三种都只需要「每帧的实唱与参考音」——每一遍跟唱都有，所以处方不会再单一。
 */
import type { NoteModel } from '../vendor/sing-attune/score-model';
import type { SessionFrame } from '../vendor/sing-attune/session-recording';
import { SCORING } from '../scoring/dictionary';

const P = SCORING.pitchPattern;

export interface NoteDeviation {
  note: NoteModel;
  /** 该音符内实唱相对参考音的平均偏差（音分，正=偏高） */
  meanCents: number;
  /** 音符内部的离散度（音分）：大 = 这个音唱得晃 */
  stdCents: number;
  /** 与前一个音的音程（半音，绝对值）；首音为 null */
  leapFromPrev: number | null;
}

export interface PitchPatterns {
  /** 整体系统性偏移（音分，正=整体偏高）；证据不足为 null */
  systematicCents: number | null;
  /** 偏移方向一致率 0–1（多少比例的音朝同一个方向偏） */
  consistency: number;
  /** 大跳（≥5 半音）之后没对准的小节 */
  leapMissMeasures: number[];
  /** 长音音高晃动明显的小节 */
  wobbleMeasures: number[];
  /** 参与诊断的音符数（太少就不该下结论） */
  judgedNotes: number;
}

/** 逐音符统计实唱与参考音的偏差。跳过帧数不足的音（没唱到/刚起头）。 */
export function noteDeviations(frames: SessionFrame[], ownNotes: NoteModel[]): NoteDeviation[] {
  const sorted = [...ownNotes].sort((a, b) => a.beat_start - b.beat_start);
  const out: NoteDeviation[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const note = sorted[i];
    const inNote = frames.filter(
      (f) => f.beat >= note.beat_start && f.beat < note.beat_start + note.duration
        && f.conf >= P.minConf && f.midi !== null && f.midi > 0 && f.expected_midi !== null,
    );
    if (inNote.length < P.minFramesPerNote) continue;
    const devs = inNote.map((f) => ((f.midi as number) - (f.expected_midi as number)) * 100);
    const mean = devs.reduce((a, b) => a + b, 0) / devs.length;
    const std = Math.sqrt(devs.reduce((a, b) => a + (b - mean) ** 2, 0) / devs.length);
    const prev = sorted[i - 1];
    out.push({
      note,
      meanCents: mean,
      stdCents: std,
      leapFromPrev: prev ? Math.abs(note.midi - prev.midi) : null,
    });
  }
  return out;
}

export function analyzePitchPatterns(frames: SessionFrame[], ownNotes: NoteModel[]): PitchPatterns {
  const devs = noteDeviations(frames, ownNotes);
  if (devs.length < P.minNotesForDiagnosis) {
    return { systematicCents: null, consistency: 0, leapMissMeasures: [], wobbleMeasures: [], judgedNotes: devs.length };
  }

  // 系统性偏移：整体均值 + 一致率。
  //
  // 一致率刻意**不是**"符号相同的比例"——那样 +5 音分和 +90 音分算同一伙，
  // 结果单个小节偏 90 音分就能把均值拉过阈值、被误报成"整段一致偏高"
  // （真实数据里撞到过）。改成"自己就偏得够多、且与整体同向"的音占比：
  // 整段一致偏才会高，个别音大偏不会。
  const mean = devs.reduce((a, d) => a + d.meanCents, 0) / devs.length;
  const dir = Math.sign(mean);
  const clearlyOffset = devs.filter(
    (d) => Math.sign(d.meanCents) === dir && Math.abs(d.meanCents) >= P.systematicCents,
  ).length;
  const consistency = clearlyOffset / devs.length;

  // 大跳失准：只看跳进 ≥5 半音的音，偏差超过命中线才算
  const leapMissMeasures = [...new Set(
    devs
      .filter((d) => d.leapFromPrev !== null && d.leapFromPrev >= P.leapSemitones
        && Math.abs(d.meanCents) > P.leapMissCents)
      .map((d) => d.note.measure),
  )].sort((a, b) => a - b);

  // 长音晃动：够长的音，内部离散度大
  const wobbleMeasures = [...new Set(
    devs
      .filter((d) => d.note.duration >= P.wobbleMinBeats && d.stdCents >= P.wobbleStdCents)
      .map((d) => d.note.measure),
  )].sort((a, b) => a - b);

  return {
    systematicCents: Math.round(mean),
    consistency: Math.round(consistency * 100) / 100,
    leapMissMeasures,
    wobbleMeasures,
    judgedNotes: devs.length,
  };
}

/** 系统性偏移是否成立（够大 + 方向够一致）。 */
export function hasSystematicOffset(p: PitchPatterns): boolean {
  return p.systematicCents !== null
    && Math.abs(p.systematicCents) >= P.systematicCents
    && p.consistency >= P.systematicConsistency;
}
