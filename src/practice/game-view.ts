/**
 * 节奏跑酷的界面层（游戏模式）。判定逻辑全在 rhythm-game.ts，这里只负责画和收输入。
 *
 * 交互：音符从右往左滑到判定线，敲空格 / 点屏幕。休止区画成斜纹，提示"这里别敲"。
 * 游戏分只做即时反馈，不进能力分也不进疗效前后测——按空格测不出唱歌。
 */
import {
  buildChart, hitFeedback, matchHit, scoreGame, HIT_WINDOW_MS, TRAVEL_MS,
  type GameScore, type Hit,
} from './rhythm-game';

interface GameOptions {
  kind: 'entry' | 'rhythm';
  beatMs: number;
  title: string;
  onDone: (score: GameScore) => void;
}

let raf: number | null = null;
let cleanup: (() => void) | null = null;

/** 开一局。返回时游戏已经在跑（等 onDone 回调）。 */
export function runRhythmGame(host: HTMLElement, opts: GameOptions): void {
  closeGame();
  const chart = buildChart(opts.kind, opts.beatMs);
  const hits: Hit[] = [];
  const used: number[] = [];

  host.innerHTML = '';
  host.hidden = false;
  const wrap = document.createElement('div');
  wrap.className = 'game-wrap';

  const head = document.createElement('div');
  head.className = 'game-head';
  const title = document.createElement('b');
  title.textContent = opts.title;
  const tip = document.createElement('span');
  // 手机上没有空格键，先说点哪儿
  tip.textContent = window.innerWidth <= 720
    ? '音符到竖线时点一下轨道'
    : '音符到竖线时敲空格（或点轨道）';
  head.append(title, tip);

  const track = document.createElement('div');
  track.className = 'game-track';
  const line = document.createElement('i');
  line.className = 'game-line';
  track.append(line);

  // 休止区（斜纹）：这段不该有动作
  for (const r of chart.rests) {
    const rest = document.createElement('i');
    rest.className = 'game-rest';
    rest.dataset.t = String(r);
    track.append(rest);
  }
  // 音符
  const noteEls = chart.notes.map((n, i) => {
    const el = document.createElement('i');
    el.className = n.entry ? 'game-note entry' : 'game-note';
    el.dataset.i = String(i);
    track.append(el);
    return el;
  });

  const flash = document.createElement('div');
  flash.className = 'game-flash';
  const counter = document.createElement('p');
  counter.className = 'game-counter';

  wrap.append(head, track, flash, counter);
  host.append(wrap);

  const startedAt = performance.now() + 900; // 给一点准备时间
  const now = (): number => performance.now() - startedAt;

  const tap = (): void => {
    const t = now();
    if (t < -HIT_WINDOW_MS) return; // 还没开始
    const idx = matchHit(chart, t, used);
    if (idx < 0) {
      flash.textContent = '空敲';
      flash.dataset.level = 'miss';
      return;
    }
    const dev = Math.round(t - chart.notes[idx].t);
    used.push(idx);
    hits.push({ index: idx, dev });
    noteEls[idx].dataset.hit = '1';
    const fb = hitFeedback(dev, chart.notes[idx].entry === true);
    flash.textContent = fb.text;
    flash.dataset.level = fb.level;
    counter.textContent = `已敲 ${hits.length} / ${chart.notes.length}`;
  };

  const onKey = (e: KeyboardEvent): void => {
    if (e.code !== 'Space') return;
    e.preventDefault();
    tap();
  };
  window.addEventListener('keydown', onKey);
  track.addEventListener('pointerdown', tap);

  const lastT = chart.notes[chart.notes.length - 1].t;
  const tick = (): void => {
    const t = now();
    const width = track.clientWidth || 1;
    const lineX = width * 0.18; // 判定线靠左，右侧留出预读空间
    for (let i = 0; i < chart.notes.length; i++) {
      // 距判定时刻还有多久 → 位置（TRAVEL_MS 走完从右到判定线的距离）
      const remain = chart.notes[i].t - t;
      const x = lineX + (remain / TRAVEL_MS) * (width - lineX);
      noteEls[i].style.left = `${x}px`;
      noteEls[i].style.opacity = remain < -HIT_WINDOW_MS && !noteEls[i].dataset.hit ? '0.25' : '1';
    }
    for (const rest of track.querySelectorAll<HTMLElement>('.game-rest')) {
      const remain = Number(rest.dataset.t) - t;
      rest.style.left = `${lineX + (remain / TRAVEL_MS) * (width - lineX)}px`;
      rest.style.width = `${(chart.beatMs / TRAVEL_MS) * (width - lineX)}px`;
    }
    if (t > lastT + HIT_WINDOW_MS + 400) {
      finish();
      return;
    }
    raf = requestAnimationFrame(tick);
  };

  function finish(): void {
    closeGame();
    const score = scoreGame(chart, hits);
    counter.textContent = score.maeMs === null
      ? '一下都没敲中——再来一次？'
      : `平均偏差 ${score.maeMs}ms · 漏敲 ${score.missed} · 得分 ${score.score}`;
    flash.textContent = score.passed ? '过关 ✅' : '还没过关';
    flash.dataset.level = score.passed ? 'good' : 'late';
    opts.onDone(score);
  }

  cleanup = (): void => {
    window.removeEventListener('keydown', onKey);
    track.removeEventListener('pointerdown', tap);
  };
  raf = requestAnimationFrame(tick);
}

/** 收掉监听与动画（切页/重开时必须调，否则空格键会被吃掉）。 */
export function closeGame(): void {
  if (raf !== null) {
    cancelAnimationFrame(raf);
    raf = null;
  }
  cleanup?.();
  cleanup = null;
}
