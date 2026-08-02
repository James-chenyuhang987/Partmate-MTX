import { describe, expect, it } from 'vitest';
import { measureScores } from './measure-scores';
import type { SessionFrame } from '../vendor/sing-attune/session-recording';

function frame(beat: number, cents: number, conf = 0.9): SessionFrame {
  return { t: beat * 500, beat, midi: 60 + cents / 100, conf, expected_midi: 60, measure: 0 };
}

const STARTS = new Map([[1, 0], [2, 4], [3, 8]]);

describe('measureScores', () => {
  it('scores per measure by hit ratio', () => {
    const frames = [
      // 小节1：6 帧全准
      ...[0, 0.5, 1, 1.5, 2, 3].map((b) => frame(b, 10)),
      // 小节2：6 帧一半偏 80 音分
      ...[4, 4.5, 5, 5.5, 6, 7].map((b, i) => frame(b, i % 2 === 0 ? 0 : 80)),
    ];
    const scores = measureScores(frames, STARTS, 12);
    expect(scores[1]).toBe(100);
    expect(scores[2]).toBe(50);
    expect(scores[3]).toBeUndefined(); // 没唱
  });

  it('skips low-confidence frames and sparse measures', () => {
    const frames = [
      ...[0, 1, 2].map((b) => frame(b, 0)), // 只有 3 帧 < MIN_FRAMES
      ...[4, 5, 6, 6.5, 7, 7.5].map((b) => frame(b, 0, 0.2)), // 低置信度全滤掉
    ];
    expect(measureScores(frames, STARTS, 12)).toEqual({});
  });
});
