// Vendored from sing-attune (https://github.com/leonarduk/sing-attune), Apache-2.0.
// Modifications: import paths flattened; see NOTICE.
import { describe, expect, it, beforeEach } from 'vitest';

import {
  buildSessionCsv,
  isSessionRecordingEnabled,
  recordSessionFrame,
  sessionStats,
  setSessionRecordingEnabled,
  startSessionRecording,
  stopSessionRecording,
} from './session-recording';

describe('session recording service', () => {
  beforeEach(() => {
    setSessionRecordingEnabled(false);
  });

  it('records aligned frames when enabled', () => {
    setSessionRecordingEnabled(true);
    expect(isSessionRecordingEnabled()).toBe(true);

    startSessionRecording({
      title: 'Homeward Bound',
      part: 'Tenor',
      tempoMarks: [{ beat: 0, bpm: 60 }],
      notes: [{ midi: 60, beat_start: 0, duration: 2, measure: 1, part: 'Tenor', lyric: null }],
    });

    recordSessionFrame({ t: 500, midi: 60.2, conf: 0.9 });
    const payload = stopSessionRecording();

    expect(payload).not.toBeNull();
    expect(payload?.frames).toHaveLength(1);
    expect(payload?.frames[0].expected_midi).toBe(60);
    expect(payload?.frames[0].measure).toBe(1);
  });

  it('builds csv and stats', () => {
    const session = {
      frames: [
        { t: 0, beat: 0, midi: 60, conf: 0.9, expected_midi: 60, measure: 1 },
        { t: 100, beat: 0.5, midi: 60.6, conf: 0.9, expected_midi: 60, measure: 1 },
        { t: 200, beat: 1, midi: 62.2, conf: 0.9, expected_midi: 62, measure: 2 },
      ],
    };

    const csv = buildSessionCsv(session);
    expect(csv.split('\n')[0]).toBe('beat,expected_midi,sung_midi,cents_deviation');

    const stats = sessionStats(session);
    expect(stats.within50Pct).toBeCloseTo(66.666, 1);
    expect(stats.within100Pct).toBe(100);
    expect(stats.worstMeasure).toBe(1);
  });
});

/** 未发声帧的口径：mic-source 检测不到音高时发 {midi: 0, conf: 0}（不是 null）。 */
describe('sessionStats 只统计发声帧', () => {
  function voiced(i: number, midi: number, expected: number, measure = 1) {
    return { t: i * 46, beat: i * 0.05, midi, conf: 0.9, expected_midi: expected, measure };
  }
  function silent(i: number, expected: number, measure = 1) {
    return { t: i * 46, beat: i * 0.05, midi: 0, conf: 0, expected_midi: expected, measure };
  }

  it('换气/辅音帧不算唱错（唱准但 30% 帧无音高，仍应满分）', () => {
    const frames = Array.from({ length: 100 }, (_, i) => (
      i % 10 < 3 ? silent(i, 60) : voiced(i, 60.1, 60)
    ));
    expect(sessionStats({ frames }).within50Pct).toBe(100);
  });

  it('整遍都没发声 → 0%（不是白给满分）', () => {
    const frames = Array.from({ length: 50 }, (_, i) => silent(i, 60));
    expect(sessionStats({ frames }).within50Pct).toBe(0);
  });

  it('最薄弱小节看真实音高偏差，不被静音小节劫持', () => {
    const frames = [
      ...Array.from({ length: 20 }, (_, i) => voiced(i, 60.3, 60, 1)), // 真偏 30 音分
      ...Array.from({ length: 20 }, (_, i) => (i % 2 ? silent(i, 62, 2) : voiced(i, 62.02, 62, 2))),
    ];
    expect(sessionStats({ frames }).worstMeasure).toBe(1);
  });
});
