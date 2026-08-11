import { describe, expect, it } from 'vitest';
import { isVoicedFrame, pitchGapVerdict } from './dictionary';

describe('isVoicedFrame', () => {
  it('mic 检测不到音高时发的 {midi: 0, conf: 0} 不算发声', () => {
    expect(isVoicedFrame({ midi: 0, conf: 0 })).toBe(false);
    expect(isVoicedFrame({ midi: null, conf: 0.9 })).toBe(false);
    expect(isVoicedFrame({ midi: 60, conf: 0.4 })).toBe(false); // 置信不够
    expect(isVoicedFrame({ midi: 60, conf: 0.9 })).toBe(true);
  });
});

describe('pitchGapVerdict', () => {
  it('唱到别的音上（宽口径也漏掉不少）→ 报唱错音', () => {
    const v = pitchGapVerdict(40, 70);
    expect(v?.tone).toBe('bad');
    expect(v?.text).toContain('30%');
  });

  it('宽口径几乎全中但严口径掉很多 → 报"音对但不够准"', () => {
    expect(pitchGapVerdict(60, 98)).toMatchObject({ tone: 'warn' });
  });

  it('唱得准就不多话', () => {
    expect(pitchGapVerdict(95, 100)).toBeNull();
  });

  it('唱错音优先于"不够准"（两条都够线时报更严重的）', () => {
    expect(pitchGapVerdict(30, 80)?.tone).toBe('bad');
  });
});
