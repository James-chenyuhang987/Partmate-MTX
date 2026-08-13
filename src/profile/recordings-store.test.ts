import { describe, expect, it } from 'vitest';
import {
  formatBytes, formatDuration, pruneForQuota, summarizeTakes, type TakeMeta,
} from './recordings-store';

const take = (id: string, at: number, size = 1000, within50Pct: number | null = null): TakeMeta => ({
  id, at, size, within50Pct,
  member: '张三', piece: '茉莉花', part: '女高', guideLevel: 'full',
  durationS: 60, mime: 'audio/webm',
});

describe('pruneForQuota', () => {
  it('条数没超就一条都不删', () => {
    expect(pruneForQuota([take('a', 3), take('b', 1)], 5, 1e9)).toEqual([]);
  });

  it('超出条数上限时删最旧的（保留最新的那批）', () => {
    const list = [take('old', 1), take('mid', 2), take('new', 3)];
    expect(pruneForQuota(list, 2, 1e9)).toEqual(['old']);
  });

  it('超出总字节上限时同样从最旧的开始删', () => {
    const list = [take('old', 1, 800), take('new', 2, 800)];
    expect(pruneForQuota(list, 99, 1000)).toEqual(['old']);
  });

  it('单条就超过字节上限时也要留住它——刚唱完就被配额删掉最费解', () => {
    expect(pruneForQuota([take('huge', 5, 9_999_999)], 99, 1000)).toEqual([]);
  });

  it('入参顺序不影响结果（内部按时间排序）', () => {
    const list = [take('new', 3), take('old', 1), take('mid', 2)];
    expect(pruneForQuota(list, 1, 1e9)).toEqual(['mid', 'old']);
  });
});

describe('summarizeTakes', () => {
  it('空库给出零值且不编造平均分', () => {
    expect(summarizeTakes([])).toEqual({
      count: 0, totalBytes: 0, totalSeconds: 0, avgWithin50Pct: null, lastAt: null,
    });
  });

  it('平均命中率只统计有分的那几遍', () => {
    const s = summarizeTakes([take('a', 1, 100, 80), take('b', 2, 200, 60), take('c', 3, 300, null)]);
    expect(s.count).toBe(3);
    expect(s.totalBytes).toBe(600);
    expect(s.totalSeconds).toBe(180);
    expect(s.avgWithin50Pct).toBe(70);
    expect(s.lastAt).toBe(3);
  });

  it('一遍都没有判定结果时平均分留空，不用 0 充数', () => {
    expect(summarizeTakes([take('a', 1), take('b', 2)]).avgWithin50Pct).toBeNull();
  });
});

describe('formatBytes / formatDuration', () => {
  it('按量级换单位', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
  });

  it('时长补零到 m:ss', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(9)).toBe('0:09');
    expect(formatDuration(125)).toBe('2:05');
    expect(formatDuration(-3)).toBe('0:00');
  });
});
