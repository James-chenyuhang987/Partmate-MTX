import { describe, expect, it } from 'vitest';
import { analyzePitchPatterns, hasSystematicOffset, noteDeviations } from './pitch-patterns';
import type { NoteModel } from '../vendor/sing-attune/score-model';
import type { SessionFrame } from '../vendor/sing-attune/session-recording';

function note(beat_start: number, midi: number, duration = 1, measure = 1): NoteModel {
  return { part: 'Soprano', beat_start, duration, midi, measure, lyric: null };
}

/**
 * 按每个音的偏差生成帧。offsets 里给每个音的偏差（音分）；
 * wobbleFor 指定哪些音要在内部忽高忽低。
 */
function framesFor(
  notes: NoteModel[],
  centsOf: (i: number) => number,
  wobbleFor: (i: number) => number = () => 0,
): SessionFrame[] {
  const out: SessionFrame[] = [];
  notes.forEach((n, i) => {
    const base = centsOf(i) / 100;
    const wob = wobbleFor(i) / 100;
    let k = 0;
    for (let b = n.beat_start; b < n.beat_start + n.duration; b += 0.1, k++) {
      out.push({
        t: b * 500,
        beat: b,
        midi: n.midi + base + (k % 2 === 0 ? wob : -wob),
        conf: 0.9,
        expected_midi: n.midi,
        measure: n.measure,
      });
    }
  });
  return out;
}

describe('noteDeviations', () => {
  const notes = [note(0, 60), note(1, 62), note(2, 64), note(3, 65)];

  it('逐音符算平均偏差与内部离散度', () => {
    const d = noteDeviations(framesFor(notes, () => 30), notes);
    expect(d).toHaveLength(4);
    expect(d[0].meanCents).toBeCloseTo(30, 0);
    expect(d[0].stdCents).toBeCloseTo(0, 0);
  });

  it('记录与前一个音的音程（首音为 null）', () => {
    const d = noteDeviations(framesFor(notes, () => 0), notes);
    expect(d[0].leapFromPrev).toBeNull();
    expect(d[1].leapFromPrev).toBe(2);
  });

  it('帧数不够的音直接跳过（没唱到不算数据）', () => {
    const sparse: SessionFrame[] = [
      { t: 0, beat: 0, midi: 60, conf: 0.9, expected_midi: 60, measure: 1 },
    ];
    expect(noteDeviations(sparse, notes)).toHaveLength(0);
  });
});

describe('系统性偏移', () => {
  const notes = [note(0, 60), note(1, 62), note(2, 64), note(3, 65), note(4, 67)];

  it('整句一致偏低 → 成立，并报出方向', () => {
    const p = analyzePitchPatterns(framesFor(notes, () => -40), notes);
    expect(p.systematicCents).toBeCloseTo(-40, 0);
    expect(p.consistency).toBe(1);
    expect(hasSystematicOffset(p)).toBe(true);
  });

  it('忽高忽低（方向不一致）不算系统性偏移', () => {
    const p = analyzePitchPatterns(framesFor(notes, (i) => (i % 2 ? 60 : -60)), notes);
    expect(hasSystematicOffset(p)).toBe(false); // 均值接近 0 或一致率不够
  });

  it('偏得很小（10 音分）不算——那是正常的人声波动', () => {
    const p = analyzePitchPatterns(framesFor(notes, () => 10), notes);
    expect(hasSystematicOffset(p)).toBe(false);
  });

  it('可判音太少不下结论', () => {
    const few = [note(0, 60), note(1, 62)];
    const p = analyzePitchPatterns(framesFor(few, () => -50), few);
    expect(p.systematicCents).toBeNull();
    expect(hasSystematicOffset(p)).toBe(false);
  });
});

describe('大跳失准', () => {
  // 第 3 个音是八度大跳（60 → 72），只有它偏
  const notes = [note(0, 60), note(1, 60), note(2, 72, 1, 2), note(3, 72, 1, 2), note(4, 71, 1, 3)];

  it('只点名跳进 ≥5 半音且没对准的音', () => {
    const p = analyzePitchPatterns(framesFor(notes, (i) => (i === 2 ? 80 : 5)), notes);
    expect(p.leapMissMeasures).toEqual([2]);
  });

  it('大跳对准了就不点名', () => {
    const p = analyzePitchPatterns(framesFor(notes, () => 5), notes);
    expect(p.leapMissMeasures).toEqual([]);
  });

  it('小音程偏了也不算大跳问题（那是一般音准）', () => {
    const stepwise = [note(0, 60), note(1, 62), note(2, 64, 1, 2), note(3, 65, 1, 2)];
    const p = analyzePitchPatterns(framesFor(stepwise, () => 90), stepwise);
    expect(p.leapMissMeasures).toEqual([]);
  });
});

describe('长音晃动', () => {
  const notes = [note(0, 60, 2), note(2, 62, 2, 2), note(4, 64, 2, 3), note(6, 65, 2, 4)];

  it('长音内部忽高忽低 → 点名该小节', () => {
    const p = analyzePitchPatterns(framesFor(notes, () => 0, (i) => (i === 1 ? 60 : 0)), notes);
    expect(p.wobbleMeasures).toEqual([2]);
  });

  it('稳住的长音不点名', () => {
    const p = analyzePitchPatterns(framesFor(notes, () => 0), notes);
    expect(p.wobbleMeasures).toEqual([]);
  });

  it('短音不参与晃动判定（短音本来就测不稳）', () => {
    const short = [note(0, 60, 0.5), note(0.5, 62, 0.5), note(1, 64, 0.5, 2), note(1.5, 65, 0.5, 2)];
    const p = analyzePitchPatterns(framesFor(short, () => 0, () => 80), short);
    expect(p.wobbleMeasures).toEqual([]);
  });
});
