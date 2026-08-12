import { describe, expect, it } from 'vitest';
import { buildPrescriptions, retestPassed, MAX_PRESCRIPTIONS } from './prescriptions';
import type { EntryResult } from '../pitch/entry-tracker';
import type { NoteModel } from '../vendor/sing-attune/score-model';

function note(measure: number): NoteModel {
  return { part: 'Alto', beat_start: (measure - 1) * 4, duration: 1, midi: 65, measure, lyric: null };
}

function entry(measure: number, verdict: EntryResult['verdict']): EntryResult {
  return { note: note(measure), expectedMs: 0, actualMs: null, deviationMs: verdict === 'ok' ? 0 : 300, verdict };
}

describe('buildPrescriptions', () => {
  it('perfect take yields no prescriptions', () => {
    expect(buildPrescriptions({
      entries: [entry(1, 'ok')], biasSpans: [], fatigueSpans: [], within50Pct: 95, worstMeasure: 3,
    })).toEqual([]);
  });

  it('entry problem produces count-in practice from previous measure', () => {
    const rx = buildPrescriptions({
      entries: [entry(3, 'late')], biasSpans: [], fatigueSpans: [], within50Pct: 95, worstMeasure: null,
    });
    expect(rx).toHaveLength(1);
    expect(rx[0]).toMatchObject({ title: '进入预备练习', fromMeasure: 2, toMeasure: 3, guideLevel: 'full' });
  });

  it('bias span produces adversarial practice raising the pulling part', () => {
    const rx = buildPrescriptions({
      entries: [], fatigueSpans: [], biasSpans: [{ part: 'Soprano', fromMeasure: 2, toMeasure: 3, noteCount: 2 }],
      within50Pct: 95, worstMeasure: null,
    });
    expect(rx[0]).toMatchObject({ title: '对抗练习', raisePart: 'Soprano', guideLevel: 'weak', fromMeasure: 2, toMeasure: 3 });
  });

  it('weak pitch adds slow-loop unless measure already covered', () => {
    const covered = buildPrescriptions({
      entries: [entry(3, 'missed')], biasSpans: [], fatigueSpans: [], within50Pct: 60, worstMeasure: 3,
    });
    expect(covered.filter((p) => p.title === '降速巩固')).toHaveLength(0); // 第3小节已被进入处方覆盖

    const uncovered = buildPrescriptions({
      entries: [], biasSpans: [], fatigueSpans: [], within50Pct: 60, worstMeasure: 4,
    });
    expect(uncovered[0]).toMatchObject({ title: '降速巩固', fromMeasure: 4, tempoMultiplier: 0.7 });
  });

  it('priority is entry > bias > pitch, capped at 3', () => {
    const rx = buildPrescriptions({
      entries: [entry(1, 'missed'), entry(2, 'early'), entry(5, 'late')],
      biasSpans: [{ part: 'Soprano', fromMeasure: 7, toMeasure: 8, noteCount: 2 }],
      fatigueSpans: [],
      within50Pct: 50, worstMeasure: 9,
    });
    expect(rx).toHaveLength(MAX_PRESCRIPTIONS);
    expect(rx.every((p) => p.title === '进入预备练习')).toBe(true);
  });
});

describe('音区疲劳处方（提案第三条诊断规则）', () => {
  it('produces a transposed slow-loop with an offline hint', () => {
    const rx = buildPrescriptions({
      entries: [], biasSpans: [], within50Pct: 95, worstMeasure: null,
      fatigueSpans: [{ phraseId: 2, fromMeasure: 5, toMeasure: 6, dropCents: 62, peakMidi: 77 }],
    });
    expect(rx).toHaveLength(1);
    expect(rx[0]).toMatchObject({
      title: '音区疲劳缓解',
      fromMeasure: 5,
      toMeasure: 6,
      transposeSemitones: -3, // 移低小三度过渡
      guideLevel: 'full',
    });
    expect(rx[0].offlineHint).toContain('气息');
    expect(rx[0].reason).toContain('62');
  });

  it('ranks below entry problems but above generic pitch weakness', () => {
    const rx = buildPrescriptions({
      entries: [entry(2, 'late')],
      biasSpans: [],
      fatigueSpans: [{ phraseId: 3, fromMeasure: 9, toMeasure: 10, dropCents: 55, peakMidi: 79 }],
      within50Pct: 50,
      worstMeasure: 12,
    });
    expect(rx.map((p) => p.title)).toEqual(['进入预备练习', '音区疲劳缓解', '降速巩固']);
  });
});

describe('节奏处方路由（优化方案 §6–9/§16）', () => {
  const base = { entries: [], biasSpans: [], fatigueSpans: [], within50Pct: 95, worstMeasure: null };

  it('rushing 跨小节 → 稳拍专项练习，dragging 同理', () => {
    const rx = buildPrescriptions({
      ...base,
      rhythmIssues: [{ priority: 3, measure: 5, toMeasure: 8, type: 'rushing', message: '第5–8小节整句越唱越赶（漂移约180ms）' }],
    });
    expect(rx).toHaveLength(1);
    expect(rx[0]).toMatchObject({ title: '稳拍专项练习', fromMeasure: 5, toMeasure: 8, tempoMultiplier: 0.75, guideLevel: 'full' });
  });

  it('duration_short → 时值保持练习，前一小节起循环', () => {
    const rx = buildPrescriptions({
      ...base,
      rhythmIssues: [{ priority: 4, measure: 6, type: 'duration_short', message: '第6小节长音只保持了目标时值的 40%' }],
    });
    expect(rx[0]).toMatchObject({ title: '时值保持练习', fromMeasure: 5, toMeasure: 6 });
  });

  it('low_coverage 与 entry 型节奏问题不生成处方（检测不到 ≠ 节奏不好；进入归 R1 管）', () => {
    expect(buildPrescriptions({
      ...base,
      rhythmIssues: [
        { priority: 99, measure: null, type: 'low_coverage', message: '本段起音检测不足' },
        { priority: 1, measure: 4, type: 'entry', message: '第4小节休止后早进约200ms' },
      ],
    })).toEqual([]);
  });

  it('小节已被更高优先级处方覆盖则跳过', () => {
    const rx = buildPrescriptions({
      ...base,
      entries: [entry(5, 'early')],
      rhythmIssues: [{ priority: 3, measure: 5, toMeasure: 6, type: 'rushing', message: '第5–6小节整句越唱越赶' }],
    });
    expect(rx.filter((p) => p.title === '稳拍专项练习')).toHaveLength(0);
  });
});

describe('音准形态处方（同样是唱不准，成因不同 → 练法不同）', () => {
  const base = { entries: [], biasSpans: [], fatigueSpans: [], within50Pct: 95, worstMeasure: null };
  const pat = (over: Partial<Parameters<typeof buildPrescriptions>[0]['pitchPatterns'] & object> = {}) => ({
    systematicCents: 0, consistency: 0, leapMissMeasures: [], wobbleMeasures: [], judgedNotes: 10, ...over,
  });

  it('整句一致偏低 → 音高锚点校准（不是降速）', () => {
    const rx = buildPrescriptions({ ...base, pitchPatterns: pat({ systematicCents: -45, consistency: 0.9 }) });
    expect(rx[0]).toMatchObject({ id: 'pitch_anchor', issueKind: 'offset' });
    expect(rx[0].reason).toContain('偏低');
    expect(rx[0].reason).toContain('45');
  });

  it('偏差接近一个半音时额外提示确认声部与八度', () => {
    const rx = buildPrescriptions({ ...base, pitchPatterns: pat({ systematicCents: -95, consistency: 0.9 }) });
    expect(rx[0].offlineHint).toContain('八度');
  });

  it('偏得小或方向不一致 → 不开锚点处方', () => {
    expect(buildPrescriptions({ ...base, pitchPatterns: pat({ systematicCents: -10, consistency: 0.9 }) })).toEqual([]);
    expect(buildPrescriptions({ ...base, pitchPatterns: pat({ systematicCents: -45, consistency: 0.4 }) })).toEqual([]);
  });

  it('大跳没跳准 → 音程锚点练习，从前一小节起', () => {
    const rx = buildPrescriptions({ ...base, pitchPatterns: pat({ leapMissMeasures: [6] }) });
    expect(rx[0]).toMatchObject({ id: 'interval_anchor', issueKind: 'leap', fromMeasure: 5, toMeasure: 6 });
  });

  it('长音晃 → 长音稳定练习（弱引导，练的是稳不是找）', () => {
    const rx = buildPrescriptions({ ...base, pitchPatterns: pat({ wobbleMeasures: [4] }) });
    expect(rx[0]).toMatchObject({ id: 'sustain_hold', issueKind: 'wobble', guideLevel: 'weak' });
  });

  it('三种形态一起出现时都开，但同一小节不重复开', () => {
    const rx = buildPrescriptions({
      ...base,
      pitchPatterns: pat({ leapMissMeasures: [6], wobbleMeasures: [6, 9] }),
    });
    const ids = rx.map((p) => p.id);
    expect(ids).toContain('interval_anchor'); // 第 6 小节归大跳
    expect(rx.filter((p) => p.fromMeasure <= 6 && p.toMeasure >= 6)).toHaveLength(1); // 不双开
    expect(ids).toContain('sustain_hold'); // 第 9 小节的晃仍然开
  });

  it('形态诊断优先于兜底的降速巩固（成因清楚就不要笼统练）', () => {
    const rx = buildPrescriptions({
      ...base, within50Pct: 50, worstMeasure: 4,
      pitchPatterns: pat({ wobbleMeasures: [4] }),
    });
    expect(rx.map((p) => p.id)).toEqual(['sustain_hold']); // 第 4 小节已被覆盖，不再开 slow_loop
  });

  it('没有形态信息时仍然走兜底（老路径不能坏）', () => {
    const rx = buildPrescriptions({ ...base, within50Pct: 50, worstMeasure: 7 });
    expect(rx[0]).toMatchObject({ id: 'slow_loop', fromMeasure: 7 });
  });

  it('兜底音准有两个练法：疗效档案说先听后唱更管用就用它', () => {
    const rx = buildPrescriptions({
      ...base, within50Pct: 50, worstMeasure: 7,
      rxPicker: (options) => options.find((o) => o.id === 'listen_echo') ?? options[0],
    });
    expect(rx[0]).toMatchObject({ id: 'listen_echo', title: '先听后唱' });
  });
});

describe('retestPassed', () => {
  it('passes at 70%', () => {
    expect(retestPassed(70)).toBe(true);
    expect(retestPassed(69.5)).toBe(false);
  });
});
