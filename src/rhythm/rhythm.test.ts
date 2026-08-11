import { describe, expect, it } from 'vitest';
import type { NoteModel, TempoMark } from '../vendor/sing-attune/score-model';
import { buildRhythmScoreModel } from './score-events';
import { matchOnsets, type FeatureFrame, type OnsetPitchFrame } from './onset-detector';
import { evaluateRhythm, huberScore, tempoToleranceMs } from './rhythm-evaluator';

// 120bpm → 500ms/拍，数字好算
const MARKS: TempoMark[] = [{ beat: 0, bpm: 120 }];

function note(beat_start: number, duration: number, midi: number, measure = 1): NoteModel {
  return { midi, beat_start, duration, measure, part: 'S', lyric: null };
}

/** 制造一个在 timeMs 处能量陡升的特征帧序列（23ms 步进，带底噪） */
function framesWithOnsets(onsetsMs: number[], totalMs: number): FeatureFrame[] {
  const frames: FeatureFrame[] = [];
  for (let t = 0; t <= totalMs; t += 23) {
    const nearOnset = onsetsMs.some((o) => t >= o && t < o + 200);
    frames.push({
      t,
      rms: nearOnset ? 0.08 : 0.002,
      spectralFlux: 0.001,
      spectralFlatness: 0.3,
      zcr: 0.1,
    });
  }
  return frames;
}

const NO_PITCH: OnsetPitchFrame[] = [];

describe('buildRhythmScoreModel', () => {
  it('beat→ms、进入标记、装饰音低置信', () => {
    const m = buildRhythmScoreModel(
      [note(0, 1, 60), note(1, 0.125, 62), note(2.5, 1, 64)],
      MARKS,
    );
    expect(m.beatMs).toBe(500);
    expect(m.events[0]).toMatchObject({ expectedOnsetMs: 0, expectedDurationMs: 500, isEntry: true });
    expect(m.events[1].confidencePolicy).toBe('low'); // 1/8 拍装饰音
    expect(m.events[2]).toMatchObject({ expectedOnsetMs: 1250, isEntry: true }); // 休止后进入
  });
});

describe('matchOnsets（单调 DP）', () => {
  const model = buildRhythmScoreModel(
    [note(0, 1, 60), note(1, 1, 64), note(2, 1, 67)],
    MARKS,
  );

  it('干净起音逐个匹配，偏差正确', () => {
    const matched = matchOnsets(model, framesWithOnsets([0, 520, 1000], 2000), NO_PITCH);
    expect(matched.map((m) => m.status)).toEqual(['matched', 'matched', 'matched']);
    expect(Math.abs(matched[1].deltaMs as number - 20)).toBeLessThanOrEqual(23); // ~+20ms（帧粒度内）
  });

  it('少唱一个音 → missed，其余不受牵连（不会把后面的起音抢来补前面）', () => {
    const matched = matchOnsets(model, framesWithOnsets([0, 1000], 2000), NO_PITCH);
    expect(matched[0].status).toBe('matched');
    expect(matched[1].status).toBe('missed');
    expect(matched[2].status).toBe('matched');
    expect(Math.abs(matched[2].deltaMs as number)).toBeLessThanOrEqual(23);
  });

  it('匹配时间严格递增（无时间回退）', () => {
    const matched = matchOnsets(model, framesWithOnsets([30, 480, 1050], 2000), NO_PITCH);
    const times = matched.filter((m) => m.actualOnsetMs !== null).map((m) => m.actualOnsetMs as number);
    for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThan(times[i - 1]);
  });
});

describe('evaluateRhythm', () => {
  const model = buildRhythmScoreModel(
    [note(0, 1, 60), note(1, 1, 64), note(2, 1, 67), note(3, 1, 69)],
    MARKS,
  );

  it('Huber 边界：0 偏差满分、半容差满分、双倍容差 0 分（不再出 200 分的老 bug）', () => {
    expect(huberScore(0, 125)).toBe(100);
    expect(huberScore(62.5, 125)).toBe(100);
    expect(huberScore(250, 125)).toBe(0);
    expect(huberScore(156, 125)).toBeGreaterThan(0);
    expect(huberScore(156, 125)).toBeLessThan(100);
  });

  it('容差节拍自适应且夹取', () => {
    expect(tempoToleranceMs(500)).toBe(125);
    expect(tempoToleranceMs(300)).toBe(100); // 夹下限
    expect(tempoToleranceMs(1000)).toBe(180); // 夹上限
  });

  it('准点演唱 → 高分；无可判事件 → 诚实 null', () => {
    const good = matchOnsets(model, framesWithOnsets([0, 500, 1000, 1500], 2500), NO_PITCH);
    const result = evaluateRhythm(model, good);
    expect(result.rhythmScore).toBeGreaterThan(85);
    expect(result.coverage).toBe(1);

    const empty = evaluateRhythm(model, matchOnsets(model, [], NO_PITCH));
    expect(empty.rhythmScore).toBeNull();
    expect(empty.issues[0].type).toBe('low_coverage');
  });

  it('长音收太早 → 时值分下降并点名', () => {
    // 起音都准，但每个音只响 200ms（期望 500ms → ratio 0.4）
    const frames: FeatureFrame[] = [];
    for (let t = 0; t <= 2500; t += 23) {
      const inNote = [0, 500, 1000, 1500].some((o) => t >= o && t < o + 200);
      frames.push({ t, rms: inNote ? 0.08 : 0.001, spectralFlux: 0.001, spectralFlatness: 0.3, zcr: 0.1 });
    }
    const result = evaluateRhythm(model, matchOnsets(model, frames, NO_PITCH));
    expect(result.durationScore).toBeLessThan(60);
    expect(result.durationShortCount).toBeGreaterThan(0);
  });
});
