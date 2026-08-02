import { describe, expect, it } from 'vitest';
import { detectFatigue } from './fatigue';
import type { NoteModel } from '../vendor/sing-attune/score-model';
import type { SessionFrame } from '../vendor/sing-attune/session-recording';

function note(beat_start: number, midi: number, duration = 1): NoteModel {
  return { midi, beat_start, duration, measure: Math.floor(beat_start / 4) + 1, part: 'S', lyric: null };
}

/** 一个乐句：低音区 4 音（beat 0-4），休止，高音区 8 音（beat 6-14） */
const NOTES = [
  note(0, 60), note(1, 62), note(2, 60), note(3, 62),
  note(6, 72), note(7, 74), note(8, 76), note(9, 77),
  note(10, 76), note(11, 74), note(12, 72), note(13, 72),
];

/** 按 beat 区间造帧，deviation 单位音分 */
function frames(spec: Array<[from: number, to: number, cents: number]>): SessionFrame[] {
  const out: SessionFrame[] = [];
  for (const [from, to, cents] of spec) {
    for (let beat = from; beat < to; beat += 0.2) {
      const n = NOTES.find((x) => beat >= x.beat_start && beat < x.beat_start + x.duration);
      if (!n) continue;
      out.push({
        t: beat * 500, beat, midi: n.midi + cents / 100, conf: 0.9,
        expected_midi: n.midi, measure: n.measure,
      });
    }
  }
  return out;
}

describe('detectFatigue', () => {
  it('flags a high phrase that sinks in its second half', () => {
    // 高音乐句 beat 6-14，中点 10：前半 +5 音分，后半 -55 音分 → 沉 60
    const spans = detectFatigue(frames([[6, 10, 5], [10, 14, -55]]), NOTES);
    expect(spans).toHaveLength(1);
    expect(spans[0].dropCents).toBeGreaterThanOrEqual(40);
    expect(spans[0].peakMidi).toBe(77);
  });

  it('ignores a phrase that merely falls back into tune from sharp', () => {
    // 前半 +60，后半 +5：下沉 55 但后半其实是准的，不是疲劳
    expect(detectFatigue(frames([[6, 10, 60], [10, 14, 5]]), NOTES)).toEqual([]);
  });

  it('ignores sinking in the low register (not a register-fatigue case)', () => {
    // 低音乐句 beat 0-4 同样下沉，但不在高音区
    expect(detectFatigue(frames([[0, 2, 5], [2, 4, -60]]), NOTES)).toEqual([]);
  });

  it('ignores a steady high phrase', () => {
    expect(detectFatigue(frames([[6, 14, -8]]), NOTES)).toEqual([]);
  });

  it('needs a usable part range', () => {
    const flatPart = [note(0, 60), note(1, 60), note(2, 61), note(3, 60)];
    expect(detectFatigue(frames([[0, 2, 0], [2, 4, -70]]), flatPart)).toEqual([]);
  });
});
