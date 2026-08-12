import { describe, expect, it } from 'vitest';
import { countWrong, withInterference } from './interference';
import type { NoteModel } from '../vendor/sing-attune/score-model';

function note(part: string, beat_start: number, midi = 60): NoteModel {
  return { part, beat_start, duration: 1, midi, measure: Math.floor(beat_start / 4) + 1, lyric: null };
}

/** 确定性 pick：总取候选列表的第一个 */
const first = () => 0;

describe('withInterference', () => {
  const notes = [
    note('Soprano', 0, 72), note('Soprano', 1, 74),
    note('Alto', 0, 60), note('Alto', 1, 62), note('Alto', 4, 64), // 前两小节（0–7 拍）一个窗
    note('Alto', 8, 65), // 第 3–4 小节，另一个窗
  ];

  it('只动指定声部，别人一个音都不改', () => {
    const out = withInterference(notes, 'Alto', 4, first);
    const soprano = out.filter((n) => n.part === 'Soprano');
    expect(soprano.every((n, i) => n.midi === notes.filter((x) => x.part === 'Soprano')[i].midi)).toBe(true);
    expect(soprano.every((n) => !n.wrong)).toBe(true);
  });

  it('每两小节错一个音（两个窗 → 两个错音）', () => {
    const out = withInterference(notes, 'Alto', 4, first);
    expect(countWrong(out)).toBe(2);
  });

  it('错音偏移在小二度到大二度之间，且真的改了音高', () => {
    const out = withInterference(notes, 'Alto', 4, first);
    for (const w of out.filter((n) => n.wrong)) {
      const original = notes.find((n) => n.part === w.part && n.beat_start === w.beat_start) as NoteModel;
      const diff = Math.abs(w.midi - original.midi);
      expect(diff).toBeGreaterThanOrEqual(1);
      expect(diff).toBeLessThanOrEqual(2);
    }
  });

  it('不改原数组（判分参考必须干净）', () => {
    const before = notes.map((n) => n.midi);
    withInterference(notes, 'Alto', 4, first);
    expect(notes.map((n) => n.midi)).toEqual(before);
  });

  it('该声部没有音符时什么都不做', () => {
    const out = withInterference(notes, 'Bass', 4, first);
    expect(countWrong(out)).toBe(0);
  });

  it('pick 返回接近 1 也不越界（Math.random 上界是开区间，但别人可能传满 1）', () => {
    const out = withInterference(notes, 'Alto', 4, () => 0.999999);
    expect(countWrong(out)).toBe(2);
    expect(out.every((n) => Number.isFinite(n.midi))).toBe(true);
  });
});
