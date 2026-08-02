import { describe, expect, it } from 'vitest';
import { allowedMeasures, parseModelJson, validateModelOutput } from './explain-guard.mjs';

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
