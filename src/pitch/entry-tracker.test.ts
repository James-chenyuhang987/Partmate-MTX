import { describe, expect, it } from 'vitest';
import { EntryTracker, findEntryNotes } from './entry-tracker';
import type { NoteModel, TempoMark } from '../vendor/sing-attune/score-model';

// 120bpm → 500ms/拍，数字好算
const MARKS: TempoMark[] = [{ beat: 0, bpm: 120 }];

function note(beat_start: number, duration: number, midi = 69): NoteModel {
  return { midi, beat_start, duration, measure: Math.floor(beat_start / 4) + 1, part: 'S', lyric: null };
}

// 曲首音 + 连音 + 半拍休止后的进入音
const NOTES = [note(0, 1), note(1, 1), note(2.5, 1)];

function frames(spec: Array<[number, number, number?]>): Array<{ t: number; midi: number; conf: number }> {
  return spec.map(([t, midi, conf]) => ({ t, midi, conf: conf ?? 0.9 }));
}

describe('findEntryNotes', () => {
  it('picks first note and after-rest notes only', () => {
    const entries = findEntryNotes(NOTES);
    expect(entries.map((n) => n.beat_start)).toEqual([0, 2.5]); // beat1 连音不算
  });
});

describe('EntryTracker · divisi 分支进入', () => {
  it('同拍两条线并成一个进入点：唱中任一条即准，不再互判漏进', () => {
    const divisi = [note(0, 1, 69), note(0, 1, 64)]; // 同拍分支
    const tracker = new EntryTracker(divisi, MARKS);
    const results = frames([[30, 64], [80, 64], [2000, 40]])
      .flatMap((f) => tracker.pushFrame(f));
    expect(results).toHaveLength(1); // 一个进入点，不是两个
    expect(results[0].verdict).toBe('ok');
    expect(results[0].note.midi).toBe(64); // 报实际唱的那条线
  });

  it('两条线都没唱才算漏进', () => {
    const divisi = [note(0, 1, 69), note(0, 1, 64)];
    const tracker = new EntryTracker(divisi, MARKS);
    const results = frames([[30, 50], [80, 50], [2000, 50]])
      .flatMap((f) => tracker.pushFrame(f));
    expect(results).toHaveLength(1);
    expect(results[0].verdict).toBe('missed');
  });
});

describe('EntryTracker', () => {
  it('accurate entry within ±150ms', () => {
    const tracker = new EntryTracker(NOTES, MARKS);
    const results = frames([[40, 69], [90, 69], [2000, 40], [3000, 40]])
      .flatMap((f) => tracker.pushFrame(f));
    const first = results.find((r) => r.note.beat_start === 0);
    expect(first?.verdict).toBe('ok');
    expect(first?.deviationMs).toBe(40);
  });

  it('late entry beyond 150ms', () => {
    const tracker = new EntryTracker(NOTES, MARKS);
    // 进入音在 beat 2.5 = 1250ms；1480ms 才到位 → 滞后 230ms
    const results = frames([[0, 69], [1480, 69], [3000, 40]])
      .flatMap((f) => tracker.pushFrame(f));
    const entry = results.find((r) => r.note.beat_start === 2.5);
    expect(entry?.verdict).toBe('late');
    expect(entry?.deviationMs).toBe(230);
  });

  it('early entry (抢拍)', () => {
    const tracker = new EntryTracker(NOTES, MARKS);
    // 1250ms 应进入，1000ms 就唱到位 → 抢 250ms
    const results = frames([[0, 69], [1000, 69], [3000, 40]])
      .flatMap((f) => tracker.pushFrame(f));
    const entry = results.find((r) => r.note.beat_start === 2.5);
    expect(entry?.verdict).toBe('early');
    expect(entry?.deviationMs).toBe(-250);
  });

  it('missed entry when pitch never reaches target in window', () => {
    const tracker = new EntryTracker(NOTES, MARKS);
    // 全程唱错音高（差 5 个半音）
    const results = frames([[40, 64], [1250, 64], [3000, 64]])
      .flatMap((f) => tracker.pushFrame(f));
    expect(results.find((r) => r.note.beat_start === 0)?.verdict).toBe('missed');
    expect(results.find((r) => r.note.beat_start === 2.5)?.verdict).toBe('missed');
  });

  it('low-confidence frames never count as onset', () => {
    const tracker = new EntryTracker(NOTES, MARKS);
    const results = frames([[40, 69, 0.2], [700, 40], [3000, 40]])
      .flatMap((f) => tracker.pushFrame(f));
    expect(results.find((r) => r.note.beat_start === 0)?.verdict).toBe('missed');
  });

  it('onset entries emit immediately from pushFrame; finalize discards unreached ones', () => {
    const tracker = new EntryTracker(NOTES, MARKS);
    const immediate = tracker.pushFrame({ t: 30, midi: 69, conf: 0.9 }); // 曲首准点进入
    expect(immediate).toHaveLength(1);
    expect(immediate[0].verdict).toBe('ok');
    // 500ms 就停了：beat2.5(1250ms) 还没到应进入时刻 → 丢弃，不算漏进
    expect(tracker.finalize(500)).toHaveLength(0);
  });

  it('finalize marks due-but-silent entries as missed', () => {
    const tracker = new EntryTracker(NOTES, MARKS);
    tracker.pushFrame({ t: 10, midi: 40, conf: 0.9 }); // 没唱到位
    // 1300ms 停：曲首(0ms)窗口未关但已到时刻 → 结算为漏进；beat2.5 已到时刻 → 也结算
    const results = tracker.finalize(1300);
    expect(results.map((r) => r.verdict)).toEqual(['missed', 'missed']);
  });
});
