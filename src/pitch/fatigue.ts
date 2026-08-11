/**
 * 音区疲劳诊断（提案第三条诊断规则，此前欠账）。
 *
 * 提案原文：「高音区乐句后半段持续渐进偏低（> 40 音分下沉）」→ 判为音区疲劳、
 * 气息支持不足 → 处方「乐句拆短 + 降速循环 → 移低小三度过渡 → 原调复测，
 * 并提示线下请教老师发声方法」。
 *
 * 与音准规则的区别：音准看的是「偏离参考多少」，这里看的是「乐句内部的走向」——
 * 前半段准、后半段一路沉下去，是气息问题不是听觉问题，处方完全不同。
 */
import type { NoteModel } from '../vendor/sing-attune/score-model';
import type { SessionFrame } from '../vendor/sing-attune/session-recording';
import { segmentPhrases } from '../vendor/sing-attune/phrase-summary';
import { SCORING } from '../scoring/dictionary';

/** 后半段相对前半段的下沉量阈值（提案：40 音分） */
export const DROP_CENTS: number = SCORING.fatigue.dropCents;
/** 后半段自身必须确实偏低，而不只是「从更高处回落」 */
const SECOND_HALF_FLAT_CENTS = SCORING.fatigue.secondHalfFlatCents;
/** 高音区判定：乐句最高音落在本声部音域的上 40% */
const HIGH_REGISTER_RATIO = SCORING.fatigue.highRegisterRatio;
/** 音域太窄（<3 半音）无从区分高低音区，跳过检测 */
const MIN_PART_RANGE = SCORING.fatigue.minPartRangeSemitones;
const CONF_MIN = SCORING.fatigue.minConf;
const MIN_FRAMES_PER_HALF = SCORING.fatigue.minFramesPerHalf;

export interface FatigueSpan {
  phraseId: number;
  fromMeasure: number;
  toMeasure: number;
  /** 后半段比前半段沉了多少音分（正数） */
  dropCents: number;
  /** 该乐句最高音 midi */
  peakMidi: number;
}

function meanDeviationCents(frames: SessionFrame[]): number | null {
  const usable = frames.filter(
    (f) => f.conf >= CONF_MIN && f.midi !== null && f.expected_midi !== null,
  );
  if (usable.length < MIN_FRAMES_PER_HALF) return null;
  const sum = usable.reduce(
    (acc, f) => acc + ((f.midi as number) - (f.expected_midi as number)) * 100,
    0,
  );
  return sum / usable.length;
}

/** 找出所有「高音区乐句后半段渐进偏低」的段落。 */
export function detectFatigue(frames: SessionFrame[], ownNotes: NoteModel[]): FatigueSpan[] {
  if (ownNotes.length === 0) return [];
  const midis = ownNotes.map((n) => n.midi);
  const lo = Math.min(...midis);
  const hi = Math.max(...midis);
  if (hi - lo < MIN_PART_RANGE) return [];
  const highThreshold = lo + (hi - lo) * HIGH_REGISTER_RATIO;

  const out: FatigueSpan[] = [];
  for (const phrase of segmentPhrases(ownNotes)) {
    const peakMidi = Math.max(...phrase.notes.map((n) => n.midi));
    if (peakMidi < highThreshold) continue; // 只查高音区乐句

    const mid = (phrase.startBeat + phrase.endBeat) / 2;
    const first = meanDeviationCents(
      frames.filter((f) => f.beat >= phrase.startBeat && f.beat < mid),
    );
    const second = meanDeviationCents(
      frames.filter((f) => f.beat >= mid && f.beat < phrase.endBeat),
    );
    if (first === null || second === null) continue;

    const drop = first - second;
    // 必须「沉得够多」且「后半段确实偏低」——从 +60 回到 +5 不算疲劳
    if (drop <= DROP_CENTS || second > SECOND_HALF_FLAT_CENTS) continue;

    out.push({
      phraseId: phrase.id,
      fromMeasure: phrase.notes[0].measure,
      toMeasure: phrase.notes[phrase.notes.length - 1].measure,
      dropCents: Math.round(drop),
      peakMidi,
    });
  }
  return out;
}
