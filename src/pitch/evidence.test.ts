import { describe, expect, it } from 'vitest';
import type { NoteModel } from '../vendor/sing-attune/score-model';
import type { SessionFrame } from '../vendor/sing-attune/session-recording';
import { assessTakeEvidence } from './evidence';

function note(measure: number, midi: number): NoteModel {
  return { midi, beat_start: (measure - 1) * 4, duration: 1, measure, part: 'S', lyric: null };
}

function frame(measure: number, midi: number, conf: number): SessionFrame {
  return { t: measure * 500, beat: (measure - 1) * 4, midi, conf, expected_midi: midi, measure };
}

const NOTES = Array.from({ length: 10 }, (_, i) => note(i + 1, 60 + i));

describe('assessTakeEvidence', () => {
  it('信号好、覆盖全 → supported，无候选', () => {
    const frames: SessionFrame[] = [];
    for (const n of NOTES) for (let k = 0; k < 8; k++) frames.push(frame(n.measure, n.midi, 0.9));
    const a = assessTakeEvidence(frames, NOTES);
    expect(a.level).toBe('supported');
    expect(a.candidates).toEqual([]);
  });

  it('低置信帧过多 → low，触发"信号较弱"候选（带练法）', () => {
    const frames: SessionFrame[] = [];
    for (const n of NOTES) {
      for (let k = 0; k < 4; k++) frames.push(frame(n.measure, n.midi, 0.9));
      // 该唱的时候信号弱（离麦远/音量小）：有参考音，但置信度读不上来
      for (let k = 0; k < 5; k++) frames.push(frame(n.measure, n.midi, 0.3));
    }
    const a = assessTakeEvidence(frames, NOTES);
    expect(a.level).toBe('low');
    const ids = a.candidates.map((c) => c.id);
    expect(ids).toContain('weak-signal');
    expect(a.candidates.every((c) => c.guidance.length > 0)).toBe(true); // 每条必须绑定练法
  });

  it('只唱了小半段 → low，触发"片段"候选', () => {
    const frames: SessionFrame[] = [];
    for (const n of NOTES.slice(0, 3)) for (let k = 0; k < 15; k++) frames.push(frame(n.measure, n.midi, 0.9));
    const a = assessTakeEvidence(frames, NOTES);
    expect(a.level).toBe('low');
    expect(a.candidates.map((c) => c.id)).toContain('short-take');
  });

  it('有效帧太少 → low，触发"数据太少"候选', () => {
    const frames = [frame(1, 60, 0.9), frame(1, 60, 0.9)];
    const a = assessTakeEvidence(frames, NOTES);
    expect(a.level).toBe('low');
    expect(a.candidates.map((c) => c.id)).toContain('too-few-frames');
  });

  // mic-source 检测不到音高时发 {midi: 0, conf: 0}——这类帧不能算"唱到了"
  it('只有静音帧覆盖的音不计入覆盖率，给出"只唱了一部分"而不是"信号弱"', () => {
    const frames: SessionFrame[] = [];
    for (const n of NOTES.slice(0, 3)) for (let k = 0; k < 15; k++) frames.push(frame(n.measure, n.midi, 0.9));
    for (const n of NOTES.slice(3)) {
      for (let k = 0; k < 15; k++) frames.push({ ...frame(n.measure, n.midi, 0), midi: 0 });
    }
    const a = assessTakeEvidence(frames, NOTES);
    expect(a.metrics.noteCoverage).toBeCloseTo(0.3, 2);
    expect(a.candidates.map((c) => c.id)).toContain('short-take');
    // 静音帧不该被当成设备/噪声问题（平均置信只看发声帧）
    expect(a.metrics.avgConf).toBeCloseTo(0.9, 2);
  });
});
