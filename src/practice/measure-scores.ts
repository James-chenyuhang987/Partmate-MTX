/**
 * 一次跟唱 → 逐小节掌握度分数（0–100）：该小节内有效帧的音准命中率
 * （≤50 音分）。供指挥端 ScoreMatrix 上报（数据模型借鉴 base44 版）。
 */
import type { SessionFrame } from '../vendor/sing-attune/session-recording';
import { SCORING } from '../scoring/dictionary';

const CONF_MIN = SCORING.measureScore.minConf;
/** 帧数太少的小节不出分（没唱到/刚起头） */
const MIN_FRAMES = 5;

export function measureScores(
  frames: SessionFrame[],
  measureStarts: Map<number, number>,
  totalBeats: number,
): Record<number, number> {
  const starts = [...measureStarts.entries()].sort((a, b) => a[1] - b[1]);
  const out: Record<number, number> = {};
  for (let i = 0; i < starts.length; i++) {
    const [measure, from] = starts[i];
    const to = starts[i + 1]?.[1] ?? totalBeats;
    const inMeasure = frames.filter(
      (f) => f.beat >= from && f.beat < to
        && f.conf >= CONF_MIN && f.midi !== null && f.expected_midi !== null,
    );
    if (inMeasure.length < MIN_FRAMES) continue;
    const hit = inMeasure.filter(
      (f) => Math.abs((f.midi as number) - (f.expected_midi as number)) * 100 <= 50,
    ).length;
    out[measure] = Math.round((hit / inMeasure.length) * 100);
  }
  return out;
}
