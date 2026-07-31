import { describe, expect, it } from 'vitest';
import { audioChroma, scoreChroma } from './chroma';
import { dtwPath, buildBeatTimeMap, beatAtTime, timeAtBeat } from './dtw';
import type { NoteModel, TempoMark } from '../vendor/sing-attune/score-model';

const MARKS: TempoMark[] = [{ beat: 0, bpm: 120 }]; // 500ms/拍

function note(beat_start: number, midi: number, duration = 1): NoteModel {
  return { midi, beat_start, duration, measure: 1, part: 'S', lyric: null };
}

/** 合成正弦"演唱"：每个音符一段纯音 */
function synth(notes: NoteModel[], sr: number, secPerBeat: number, leadS = 0): Float32Array {
  const total = Math.max(...notes.map((n) => n.beat_start + n.duration)) * secPerBeat + leadS;
  const out = new Float32Array(Math.round(total * sr));
  for (const n of notes) {
    const f = 440 * 2 ** ((n.midi - 69) / 12);
    const s0 = Math.round((n.beat_start * secPerBeat + leadS) * sr);
    const s1 = Math.round(((n.beat_start + n.duration) * secPerBeat + leadS) * sr);
    for (let i = s0; i < Math.min(s1, out.length); i++) {
      out[i] += 0.5 * Math.sin((2 * Math.PI * f * (i - s0)) / sr);
    }
  }
  return out;
}

const MELODY = [note(0, 60), note(1, 62), note(2, 64), note(3, 65), note(4, 67), note(5, 65), note(6, 64), note(7, 60)];

describe('chroma', () => {
  it('audio chroma peaks at the sung pitch class', () => {
    const sr = 22050;
    const samples = synth([note(0, 69, 2)], sr, 0.5); // A4
    const frames = audioChroma(samples, sr);
    const midFrame = frames[Math.floor(frames.length / 2)];
    expect(midFrame.indexOf(Math.max(...midFrame))).toBe(9); // A = pc 9
  });

  it('score chroma maps frames to beats', () => {
    const s = scoreChroma(MELODY, MARKS, 8);
    expect(s.frames.length).toBe(s.beatOfFrame.length);
    expect(s.beatOfFrame[0]).toBeCloseTo(0, 5);
    expect(s.beatOfFrame[s.beatOfFrame.length - 1]).toBeLessThanOrEqual(8);
  });
});

describe('dtw alignment', () => {
  it('same-tempo audio aligns near-identically', () => {
    const sr = 22050;
    const samples = synth(MELODY, sr, 0.5); // 与谱面同速
    const a = audioChroma(samples, sr);
    const s = scoreChroma(MELODY, MARKS, 8);
    const map = buildBeatTimeMap(dtwPath(a, s.frames), s.beatOfFrame, 0.1);
    // beat 4 应在 ~2.0s
    expect(timeAtBeat(map, 4)).toBeGreaterThan(1.6);
    expect(timeAtBeat(map, 4)).toBeLessThan(2.4);
  });

  it('slower audio with lead-in still maps beats to late times', () => {
    const sr = 22050;
    // 慢 25%（0.625s/拍）+ 1 秒前奏空白
    const samples = synth(MELODY, sr, 0.625, 1.0);
    const a = audioChroma(samples, sr);
    const s = scoreChroma(MELODY, MARKS, 8);
    const map = buildBeatTimeMap(dtwPath(a, s.frames), s.beatOfFrame, 0.1);
    const t4 = timeAtBeat(map, 4);
    // 理论位置 1.0 + 4*0.625 = 3.5s，容差 ±0.6
    expect(t4).toBeGreaterThan(2.9);
    expect(t4).toBeLessThan(4.1);
    // 反向映射一致性
    expect(beatAtTime(map, t4)).toBeCloseTo(4, 0);
  });
});
