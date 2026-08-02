import { describe, expect, it } from 'vitest';
import { buildObservation } from './observation';
import type { NoteModel } from '../vendor/sing-attune/score-model';
import type { SessionFrame } from '../vendor/sing-attune/session-recording';

function note(beat_start: number, midi: number): NoteModel {
  return { midi, beat_start, duration: 1, measure: Math.floor(beat_start / 4) + 1, part: 'S', lyric: null };
}

/** 两个乐句：beat 0-4 与 beat 6-10（中间休止切断） */
const NOTES = [
  note(0, 60), note(1, 62), note(2, 64), note(3, 65),
  note(6, 67), note(7, 69), note(8, 71), note(9, 72),
];

function frames(spec: Array<[from: number, to: number, cents: number]>): SessionFrame[] {
  const out: SessionFrame[] = [];
  for (const [from, to, cents] of spec) {
    for (let beat = from; beat < to; beat += 0.2) {
      const n = NOTES.find((x) => beat >= x.beat_start && beat < x.beat_start + x.duration);
      if (!n) continue;
      out.push({ t: beat * 500, beat, midi: n.midi + cents / 100, conf: 0.9, expected_midi: n.midi, measure: n.measure });
    }
  }
  return out;
}

describe('buildObservation', () => {
  it('summarises each phrase with hit rate, mean and trend', () => {
    // 乐句1 全准；乐句2 前半准、后半沉 80 音分
    const obs = buildObservation(frames([[0, 4, 5], [6, 8, 0], [8, 10, -80]]), NOTES);
    expect(obs.phrases).toHaveLength(2);
    expect(obs.phrases[0]).toMatchObject({ fromMeasure: 1, hitPct: 100 });
    expect(obs.phrases[0].trendCents).toBe(0);
    // 乐句2 的走向应为明显负值（越唱越低）——这正是规则看不见、要给 LLM 看的形态
    expect(obs.phrases[1].trendCents).toBeLessThan(-60);
    expect(obs.phrases[1].hitPct).toBeLessThan(100);
    expect(obs.phrases[1].peakNote).toBe('C5');
  });

  it('attaches per-note detail only for the weakest phrases', () => {
    const obs = buildObservation(frames([[0, 4, 2], [6, 10, -90]]), NOTES);
    // 乐句1 满分不进明细，乐句2 进
    expect(obs.detail.map((d) => d.phraseId)).toEqual([2]);
    expect(obs.detail[0].notes.length).toBeGreaterThan(0);
    expect(obs.detail[0].notes[0]).toHaveProperty('expected');
    expect(obs.detail[0].notes[0].meanCents).toBeLessThan(-50);
  });

  it('skips phrases with too few voiced frames', () => {
    const obs = buildObservation(frames([[0, 4, 0]]), NOTES); // 只唱了第一句
    expect(obs.phrases.map((p) => p.id)).toEqual([1]);
  });
});
