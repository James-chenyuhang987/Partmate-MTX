import { describe, expect, it, beforeEach } from 'vitest';
import {
  appendRxAttempt, backfillRetention, describeStats, effectivenessScore, loadRxAttempts,
  pickByEffectiveness, rxStats, type RxAttempt,
} from './rx-attempts';

type NewAttempt = Omit<RxAttempt, 'gain' | 'effective'>;

function attempt(over: Partial<NewAttempt> = {}): NewAttempt {
  return {
    timestamp: '2026-08-12T00:00:00.000Z',
    scoringVersion: 'v3',
    piece: '练声曲',
    part: 'Soprano',
    rxId: 'entry_prep',
    issueKind: 'entry',
    fromMeasure: 3,
    toMeasure: 4,
    guideLevel: 'full',
    baselineScore: 60,
    postScore: 72,
    ...over,
  };
}

describe('appendRxAttempt', () => {
  beforeEach(() => localStorage.clear());

  it('自己算提升量与是否有效（+12 达线，+2 不算）', () => {
    const big = appendRxAttempt(attempt()).attempt;
    expect(big.gain).toBe(12);
    expect(big.effective).toBe(true);

    const small = appendRxAttempt(attempt({ baselineScore: 70, postScore: 72 })).attempt;
    expect(small.gain).toBe(2);
    expect(small.effective).toBe(false);
  });

  it('写进 localStorage 且能读回', () => {
    appendRxAttempt(attempt());
    expect(loadRxAttempts()).toHaveLength(1);
  });
});

describe('rxStats', () => {
  it('优先用「这类问题 + 这张处方」，没有才退到这张处方的全部记录', () => {
    const rows = [
      appendRxAttempt(attempt({ issueKind: 'entry', baselineScore: 50, postScore: 70 })).attempt, // +20
      appendRxAttempt(attempt({ issueKind: 'pitch', baselineScore: 50, postScore: 52 })).attempt, // +2
    ];
    expect(rxStats(rows, 'entry_prep', 'entry')?.avgGain).toBe(20); // 只算 entry 那条
    expect(rxStats(rows, 'entry_prep', 'fatigue')?.count).toBe(2); // 无同类记录 → 退到全部
    expect(rxStats(rows, 'count_in_entry', 'entry')).toBeNull(); // 没练过就是没数据
  });

  it('只统计同口径的记录（口径变了分数含义也变了）', () => {
    const rows = [appendRxAttempt(attempt({ scoringVersion: 'v2' })).attempt];
    expect(rxStats(rows, 'entry_prep', 'entry', 'v3')).toBeNull();
    expect(rxStats(rows, 'entry_prep', 'entry', 'v2')?.count).toBe(1);
  });
});

describe('effectivenessScore（置信收缩）', () => {
  it('练 1 次 +18 不该压过练 8 次 +12', () => {
    const once = rxStats([appendRxAttempt(attempt({ baselineScore: 50, postScore: 68 })).attempt], 'entry_prep', 'entry');
    const many = rxStats(
      Array.from({ length: 8 }, () => appendRxAttempt(attempt({ baselineScore: 50, postScore: 62 })).attempt),
      'entry_prep', 'entry',
    );
    expect(effectivenessScore(once, 0)).toBeLessThan(effectivenessScore(many, 0));
  });

  it('没数据就返回 fallback（= 规则给的默认顺序）', () => {
    expect(effectivenessScore(null, 7)).toBe(7);
  });

  it('保持率高的练法排前面（同样的平均改善）', () => {
    const kept = rxStats([{ ...appendRxAttempt(attempt()).attempt, retentionScore: 71, retentionKept: true }], 'entry_prep', 'entry');
    const lost = rxStats([{ ...appendRxAttempt(attempt()).attempt, retentionScore: 55, retentionKept: false }], 'entry_prep', 'entry');
    expect(effectivenessScore(kept, 0)).toBeGreaterThan(effectivenessScore(lost, 0));
  });
});

describe('backfillRetention', () => {
  beforeEach(() => localStorage.clear());
  const where = { piece: '练声曲', part: 'Soprano' };
  const flat = (score: number | null) => () => score;

  it('复测分数回填到带引导的处方记录上', () => {
    const list = appendRxAttempt(attempt({ baselineScore: 60, postScore: 80 })).attempts;
    const { updated } = backfillRetention(flat(78), where, list);
    expect(updated[0].retentionScore).toBe(78);
    expect(updated[0].retentionKept).toBe(true); // 只掉 2 分，在容差内
  });

  it('掉太多算没保持住', () => {
    const list = appendRxAttempt(attempt({ baselineScore: 60, postScore: 80 })).attempts;
    expect(backfillRetention(flat(60), where, list).updated[0].retentionKept).toBe(false);
  });

  it('练过好几张处方时一次全查（不能只填最近那张）', () => {
    let list = appendRxAttempt(attempt({ rxId: 'entry_prep', fromMeasure: 3, toMeasure: 4, postScore: 80 })).attempts;
    list = appendRxAttempt(attempt({ rxId: 'slow_loop', fromMeasure: 9, toMeasure: 9, postScore: 70 }), list).attempts;
    // 各段按自己的小节取分：3–4 段考了 78、第 9 小节考了 50
    const { updated } = backfillRetention((from) => (from === 9 ? 50 : 78), where, list);
    expect(updated).toHaveLength(2);
    expect(updated.find((a) => a.rxId === 'entry_prep')?.retentionKept).toBe(true);
    expect(updated.find((a) => a.rxId === 'slow_loop')?.retentionKept).toBe(false);
  });

  it('这次没唱到那段就留着下次查，不硬填', () => {
    const list = appendRxAttempt(attempt()).attempts;
    expect(backfillRetention(flat(null), where, list).updated).toHaveLength(0);
  });

  it('已查过、无引导记录、别的曲子都不动', () => {
    const done = [{ ...appendRxAttempt(attempt()).attempt, retentionScore: 70, retentionKept: true }];
    expect(backfillRetention(flat(50), where, done).updated).toHaveLength(0);

    const unguided = [appendRxAttempt(attempt({ guideLevel: 'none' })).attempt];
    expect(backfillRetention(flat(70), where, unguided).updated).toHaveLength(0);

    const otherPiece = [appendRxAttempt(attempt({ piece: '别的曲子' })).attempt];
    expect(backfillRetention(flat(70), where, otherPiece).updated).toHaveLength(0);
  });
});

describe('pickByEffectiveness（同一问题挑练法 = 个性化真正落地的地方）', () => {
  const options = [
    { id: 'entry_prep', issueKind: 'entry' },   // 规则默认（保守）
    { id: 'count_in_entry', issueKind: 'entry' },
  ];

  it('没有疗效数据时用规则默认的第一个', () => {
    expect(pickByEffectiveness(options, []).id).toBe('entry_prep');
  });

  it('备选练法在这个人身上反复更管用 → 翻盘默认', () => {
    const attempts = [
      ...Array.from({ length: 3 }, () => appendRxAttempt(attempt({ rxId: 'entry_prep', baselineScore: 60, postScore: 62 })).attempt),
      ...Array.from({ length: 5 }, () => appendRxAttempt(attempt({ rxId: 'count_in_entry', baselineScore: 60, postScore: 75 })).attempt),
    ];
    expect(pickByEffectiveness(options, attempts).id).toBe('count_in_entry');
  });

  it('只赢过一次翻不了盘（样本太少，先验还压得住）', () => {
    const attempts = [appendRxAttempt(attempt({ rxId: 'count_in_entry', baselineScore: 60, postScore: 68 })).attempt];
    expect(pickByEffectiveness(options, attempts).id).toBe('entry_prep');
  });

  it('别的口径的记录不参与挑选', () => {
    const attempts = Array.from({ length: 5 }, () => appendRxAttempt(
      attempt({ rxId: 'count_in_entry', baselineScore: 60, postScore: 80, scoringVersion: 'v2' }),
    ).attempt);
    expect(pickByEffectiveness(options, attempts, 'v3').id).toBe('entry_prep');
  });
});

describe('describeStats', () => {
  it('没数据不编话', () => {
    expect(describeStats(null)).toBeNull();
  });

  it('有数据就说清次数、有效次数、平均改善', () => {
    const s = rxStats([appendRxAttempt(attempt()).attempt], 'entry_prep', 'entry');
    expect(describeStats(s)).toContain('练过 1 次');
    expect(describeStats(s)).toContain('+12.0');
  });
});
