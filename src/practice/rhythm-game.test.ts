import { describe, expect, it } from 'vitest';
import {
  buildChart, gameKindFor, hitFeedback, matchHit, scoreGame, HIT_WINDOW_MS, type Hit,
} from './rhythm-game';

describe('buildChart', () => {
  it('进入类关卡有休止段，且休止后那一下标了 entry', () => {
    const c = buildChart('entry', 500);
    expect(c.rests).toEqual([2000, 2500]);
    expect(c.notes.filter((n) => n.entry)).toHaveLength(1);
    expect(c.notes.find((n) => n.entry)?.t).toBe(3000);
  });

  it('节奏类关卡是连续节奏型，没有休止', () => {
    const c = buildChart('rhythm', 500);
    expect(c.rests).toEqual([]);
    expect(c.notes.length).toBeGreaterThan(6);
  });

  it('速度跟着处方走（降速时音符间距变宽）', () => {
    expect(buildChart('rhythm', 800).notes[1].t).toBe(800);
  });
});

describe('matchHit', () => {
  const chart = buildChart('rhythm', 500);

  it('取窗口内最近的音符', () => {
    expect(matchHit(chart, 20, [])).toBe(0);
    expect(matchHit(chart, 480, [])).toBe(1); // 离第 1 个音（500ms）更近
  });

  it('已经敲过的音符不再匹配（一下不能顶两个）', () => {
    expect(matchHit(chart, 20, [0])).toBe(-1); // 附近只有 0 号，已用掉
  });

  it('窗口外算空敲（最后一个音之后再敲）', () => {
    const last = chart.notes[chart.notes.length - 1].t;
    expect(matchHit(chart, last + HIT_WINDOW_MS + 10, [])).toBe(-1);
  });
});

describe('scoreGame', () => {
  const chart = buildChart('rhythm', 500);
  const perfect: Hit[] = chart.notes.map((_, i) => ({ index: i, dev: 0 }));

  it('全中且很准 → 满分通过', () => {
    const s = scoreGame(chart, perfect);
    expect(s.score).toBe(100);
    expect(s.maeMs).toBe(0);
    expect(s.passed).toBe(true);
  });

  it('漏敲会扣分而且不通过（哪怕敲中的都很准）', () => {
    const s = scoreGame(chart, perfect.slice(0, -2));
    expect(s.missed).toBe(2);
    expect(s.score).toBeLessThan(100);
    expect(s.passed).toBe(false);
  });

  it('偏差超过通过线就不通过', () => {
    const sloppy: Hit[] = chart.notes.map((_, i) => ({ index: i, dev: 120 }));
    expect(scoreGame(chart, sloppy).passed).toBe(false);
    expect(scoreGame(chart, sloppy, 150).passed).toBe(true); // 处方放宽通过线
  });

  it('一下没敲 → 0 分、平均偏差诚实为 null', () => {
    const s = scoreGame(chart, []);
    expect(s.score).toBe(0);
    expect(s.maeMs).toBeNull();
    expect(s.passed).toBe(false);
  });
});

describe('hitFeedback', () => {
  it('准 / 早 / 晚 分开说，进入那一下单独提示', () => {
    expect(hitFeedback(20, false).level).toBe('good');
    expect(hitFeedback(20, true).text).toBe('进入准时！');
    expect(hitFeedback(-150, false)).toMatchObject({ level: 'early' });
    expect(hitFeedback(150, true).text).toContain('进入晚了');
  });
});

describe('gameKindFor', () => {
  it('节奏与起唱类问题有游戏', () => {
    expect(gameKindFor('entry')).toBe('entry');
    expect(gameKindFor('rushing')).toBe('rhythm');
    expect(gameKindFor('duration_short')).toBe('rhythm');
  });

  it('音准类问题没有游戏——按空格测不出音准，不假装有', () => {
    expect(gameKindFor('pitch')).toBeNull();
    expect(gameKindFor('offset')).toBeNull();
    expect(gameKindFor('leap')).toBeNull();
    expect(gameKindFor('wobble')).toBeNull();
    expect(gameKindFor('bias')).toBeNull();
  });
});
