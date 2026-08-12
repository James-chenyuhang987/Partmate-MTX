import { describe, expect, it } from 'vitest';
import { intervalName, summarizePlan, type PlanVoice } from './plan';

const SR = 100; // 测试用 100 采样/秒，数字好算

const plan: PlanVoice[] = [
  {
    name: 'H1_3rd_above',
    notes: [
      { start: 0, end: 200, semitones: 4 },     // 0–2s，大三度上
      { start: 300, end: 400, semitones: 3 },   // 3–4s，小三度上
    ],
  },
  {
    name: 'H3_6th_below',
    notes: [{ start: 800, end: 1000, semitones: -9 }], // 8–10s，只在最后进
  },
];

describe('summarizePlan', () => {
  it('覆盖率按发声时长 / 全曲时长', () => {
    const { voices, totalSec } = summarizePlan(plan, 10, SR);
    expect(totalSec).toBe(10);
    expect(voices[0].voicedSec).toBe(3); // 2s + 1s
    expect(voices[0].coverage).toBeCloseTo(0.3, 5);
    expect(voices[1].coverage).toBeCloseTo(0.2, 5); // H3 只唱 2s——这正是段落规则的效果
  });

  it('不给全曲时长就用编排里最晚的时刻', () => {
    const { totalSec } = summarizePlan(plan, 0, SR);
    expect(totalSec).toBe(10);
  });

  it('音程分布按时长降序，不是按出现次数', () => {
    const { voices } = summarizePlan(plan, 10, SR);
    expect(voices[0].intervals).toEqual([
      { semitones: 4, seconds: 2 },
      { semitones: 3, seconds: 1 },
    ]);
  });

  it('时间轴片段按时间排好序（plan.json 不保证有序）', () => {
    const shuffled: PlanVoice[] = [{
      name: 'H',
      notes: [{ start: 500, end: 600, semitones: 3 }, { start: 0, end: 100, semitones: 3 }],
    }];
    const { voices } = summarizePlan(shuffled, 10, SR);
    expect(voices[0].segments.map((s) => s.from)).toEqual([0, 5]);
  });

  it('空编排不炸（planner 可能整段不唱）', () => {
    const { voices, totalSec } = summarizePlan([{ name: 'H2', notes: [] }], 0, SR);
    expect(voices[0].coverage).toBe(0);
    expect(voices[0].voicedSec).toBe(0);
    expect(totalSec).toBe(0);
  });
});

describe('intervalName', () => {
  it('把半音数说成音乐里的叫法', () => {
    expect(intervalName(4)).toBe('大三度上');
    expect(intervalName(-3)).toBe('小三度下');
    expect(intervalName(-9)).toBe('大六度下');
    expect(intervalName(0)).toBe('同音');
  });

  it('超出一个八度的怪音程退化成半音数，不瞎编名字', () => {
    expect(intervalName(15)).toBe('15 半音上');
  });
});
