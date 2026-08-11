import { describe, expect, it } from 'vitest';
import { allowedMeasures, claimViolations, parseModelJson, validateModelOutput } from './explain-guard.mjs';

const DIAG = {
  worstMeasure: 7,
  entryIssues: [{ measure: 3, verdict: '滞后' }],
  biasSpans: [{ part: 'Soprano', fromMeasure: 10, toMeasure: 12 }],
  fatigueSpans: [{ fromMeasure: 15, toMeasure: 16, dropCents: 55 }],
  observation: {
    phrases: [{ id: 1, fromMeasure: 1, toMeasure: 2 }],
    detail: [{ phraseId: 1, notes: [{ measure: 2 }, { measure: 20 }] }],
  },
};

describe('allowedMeasures', () => {
  it('collects every measure that appears anywhere in the diagnosis', () => {
    const set = allowedMeasures(DIAG);
    expect([...set].sort((a, b) => a - b)).toEqual([1, 2, 3, 7, 10, 11, 12, 15, 16, 20]);
  });

  it('handles an empty diagnosis without throwing', () => {
    expect(allowedMeasures({}).size).toBe(0);
    expect(allowedMeasures(null).size).toBe(0);
  });
});

describe('parseModelJson', () => {
  it('parses plain JSON', () => {
    expect(parseModelJson('{"note":"好"}')).toEqual({ note: '好' });
  });

  it('strips ```json fences', () => {
    expect(parseModelJson('```json\n{"note":"好"}\n```')).toEqual({ note: '好' });
  });

  it('digs the object out of surrounding prose', () => {
    expect(parseModelJson('这是结果：{"note":"好"} 完毕')).toEqual({ note: '好' });
  });

  it('returns null on garbage', () => {
    expect(parseModelJson('完全不是 JSON')).toBeNull();
    expect(parseModelJson(null)).toBeNull();
  });
});

describe('validateModelOutput（防幻觉闸门）', () => {
  const allowed = allowedMeasures(DIAG);

  it('accepts output citing only real measures', () => {
    const r = validateModelOutput({ note: '第7小节偏低', pattern: '高音下滑', cites: [7, 12] }, allowed);
    expect(r).toMatchObject({ ok: true, note: '第7小节偏低', pattern: '高音下滑', cites: [7, 12] });
  });

  it('REJECTS output citing a measure that never appeared', () => {
    const r = validateModelOutput({ note: '第99小节要注意', cites: [7, 99] }, allowed);
    expect(r).toMatchObject({ ok: false, reason: 'hallucinated-measures', bogus: [99] });
  });

  it('accepts empty cites (no measure mentioned)', () => {
    expect(validateModelOutput({ note: '整体不错', cites: [] }, allowed).ok).toBe(true);
  });

  it('normalises a blank pattern to null', () => {
    expect(validateModelOutput({ note: '好', pattern: '   ', cites: [] }, allowed).pattern).toBeNull();
    expect(validateModelOutput({ note: '好', cites: [] }, allowed).pattern).toBeNull();
  });

  it('rejects missing or empty note', () => {
    expect(validateModelOutput({ cites: [] }, allowed)).toMatchObject({ ok: false, reason: 'format' });
    expect(validateModelOutput({ note: '  ' }, allowed)).toMatchObject({ ok: false, reason: 'format' });
    expect(validateModelOutput(null, allowed)).toMatchObject({ ok: false, reason: 'format' });
  });
});

describe('claimViolations（Claims 级硬审核）', () => {
  const diagnosis = {
    entryIssues: [
      { measure: 19, verdict: '滞后' },
      { measure: 7, verdict: '漏进' },
    ],
    biasSpans: [],
  };

  it('进入方向说反：诊断滞后，文本写抢拍 → 拦', () => {
    const v = claimViolations('第19小节进入抢拍了，注意提前准备。', diagnosis);
    expect(v.length).toBe(1);
    expect(v[0]).toContain('第19小节');
    expect(v[0]).toContain('抢拍');
  });

  it('方向说对：诊断滞后，文本写偏晚 → 过', () => {
    expect(claimViolations('第19小节进入偏晚，建议从前一小节数拍。', diagnosis)).toEqual([]);
  });

  it('没提小节的一般性表述不受方向检查限制', () => {
    expect(claimViolations('整体上进入偏晚的情况要注意。', diagnosis)).toEqual([]);
  });

  it('无偏向证据断言"被带跑" → 拦；有证据 → 过', () => {
    expect(claimViolations('你被 Alto 带跑了。', diagnosis).length).toBe(1);
    const withBias = { ...diagnosis, biasSpans: [{ part: 'Alto', fromMeasure: 3, toMeasure: 4 }] };
    expect(claimViolations('第3小节被 Alto 带跑了。', withBias)).toEqual([]);
  });

  it('越界因果（气息/声带）→ 拦；陈述现象 → 过', () => {
    expect(claimViolations('高音区下沉说明你气息不足。', diagnosis).length).toBe(1);
    expect(claimViolations('高音区乐句后半段音高逐渐偏低，建议降速练习，原因可请老师当面确认。', diagnosis)).toEqual([]);
  });

  it('多句多违规逐条给出（重写提示要用）', () => {
    const v = claimViolations('第19小节抢拍了。你被 Tenor 带跑了。这是声带紧张导致的。', diagnosis);
    expect(v.length).toBe(3);
  });
});

describe('validateModelOutput 带诊断数据（Claims 审核集成）', () => {
  const diagnosis = { entryIssues: [{ measure: 5, verdict: '抢拍' }], biasSpans: [] };
  const allowed = new Set([5]);

  it('文本违规 → claim-violations + 违规清单', () => {
    const r = validateModelOutput({ note: '第5小节进入偏晚。', cites: [5] }, allowed, diagnosis);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('claim-violations');
    expect(r.violations.length).toBe(1);
  });

  it('文本合规 → 通过；不传诊断 → 跳过 Claims 审核（兼容旧调用）', () => {
    expect(validateModelOutput({ note: '第5小节进入偏早，抢拍了。', cites: [5] }, allowed, diagnosis).ok).toBe(true);
    expect(validateModelOutput({ note: '第5小节进入偏晚。', cites: [5] }, allowed).ok).toBe(true);
  });

  it('幻觉小节现在也带 violations（喂给重写提示）', () => {
    const r = validateModelOutput({ note: 'x', cites: [99] }, allowed, diagnosis);
    expect(r.reason).toBe('hallucinated-measures');
    expect(r.violations[0]).toContain('99');
  });
});
