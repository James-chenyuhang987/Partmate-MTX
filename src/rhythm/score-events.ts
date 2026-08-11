/**
 * 参考音事件（节奏检测的"标准答案时间轴"）。
 * 移植自 part-mate-flow 的 ScoreModel.buildReferenceEvents，改吃我们的
 * NoteModel + tempo_marks：beat → ms 走 beatToSeconds（支持变速），
 * 乐句归属走 vendored segmentPhrases（与乐句反馈同一套切分）。
 */
import type { NoteModel, TempoMark } from '../vendor/sing-attune/score-model';
import { beatToSeconds } from '../vendor/sing-attune/engine';
import { segmentPhrases } from '../vendor/sing-attune/phrase-summary';
import { SCORING } from '../scoring/dictionary';

export interface ReferenceNoteEvent {
  index: number;
  expectedOnsetMs: number;
  expectedDurationMs: number;
  measure: number;
  midi: number;
  /** 曲首或休止后进入（判定容差用 entry 口径） */
  isEntry: boolean;
  /** 与前音同音高（±1 半音）：音高变化候选不可靠，只用声学候选 */
  isRepeatedPitch: boolean;
  /** 装饰音/极短音标 low：匹配后不参与判分 */
  confidencePolicy: 'normal' | 'low';
  phraseId: number | null;
}

export interface RhythmScoreModel {
  events: ReferenceNoteEvent[];
  /** 每拍毫秒（取首个速度标记；容差夹取用，非时间轴） */
  beatMs: number;
}

export function buildRhythmScoreModel(notes: NoteModel[], tempoMarks: TempoMark[]): RhythmScoreModel {
  const sorted = [...notes].sort((a, b) => a.beat_start - b.beat_start);
  const bpm = tempoMarks[0]?.bpm ?? 120;
  const beatMs = 60000 / bpm;

  // 乐句归属：note → 乐句序号（与乐句反馈同一套切分）
  const phraseOf = new Map<NoteModel, number>();
  segmentPhrases(sorted).forEach((seg, i) => {
    for (const n of seg.notes) phraseOf.set(n, i);
  });

  const events: ReferenceNoteEvent[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const n = sorted[i];
    const onsetMs = beatToSeconds(n.beat_start, tempoMarks, 1) * 1000;
    const endMs = beatToSeconds(n.beat_start + n.duration, tempoMarks, 1) * 1000;
    const prev = sorted[i - 1];
    events.push({
      index: i,
      expectedOnsetMs: onsetMs,
      expectedDurationMs: endMs - onsetMs,
      measure: n.measure,
      midi: n.midi,
      isEntry: i === 0
        || n.beat_start - (prev.beat_start + prev.duration) >= SCORING.entry.gapBeats,
      isRepeatedPitch: prev !== undefined && Math.abs(prev.midi - n.midi) <= 1,
      confidencePolicy: n.duration < SCORING.rhythm.minJudgeableBeats ? 'low' : 'normal',
      phraseId: phraseOf.get(n) ?? null,
    });
  }
  return { events, beatMs };
}
