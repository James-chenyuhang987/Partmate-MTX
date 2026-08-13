/**
 * 新手引导（聚光罩 + 气泡）——移植 part-mate-flow 的 TourOverlay/TourTooltip。
 *
 * 原型是 React + framer-motion，这里是 vanilla：聚光效果靠一个巨大的 box-shadow
 * 把除目标元素外的整屏压暗（`0 0 0 9999px`），比挖遮罩洞省事且不挡滚动。
 *
 * 引导文案本身照搬原型（他们是按我们的五步闭环写的），锚点用现有元素 id，
 * 所以不需要为引导改动 DOM 结构——少一处"改 UI 就白屏"的风险。
 */

export interface TourStep {
  /** 目标元素 id；不填则整屏居中（用于开场/结束语） */
  target?: string;
  title: string;
  content: string;
}

const SEEN_KEY = (id: string) => `partmate.tour.${id}`;

export const TOURS: Record<string, TourStep[]> = {
  home: [
    {
      title: '欢迎使用声伴 PartMate 👋',
      content: '这是合唱团的分声部 AI 陪练。花 1 分钟带你认识核心功能——随时点「跳过」结束。',
    },
    {
      target: 'home-student',
      title: '团员入口',
      content: '团员从这里进入五步闭环：跟练 → 练习反馈 → 专项练习 → 无引导复测 → 练习报告。',
    },
    {
      target: 'home-conductor',
      title: '指挥入口',
      content: '指挥在这里看全团数据：薄弱小节热力图、各团员练习情况，以及团员自愿提交的录音。',
    },
    {
      target: 'home-profile',
      title: '个人项目',
      content: '每次跟唱都会在这台设备上自动留一份录音。想听听自己当时唱成什么样，来这里翻。录音不上传。',
    },
    {
      target: 'tour-btn',
      title: '随时回看',
      content: '任何页面点右下角「新手指南」，都能重新打开当前页面的引导。',
    },
  ],
  profile: [
    {
      title: '这是你的个人项目',
      content: '这里只放你自己的东西：历次跟唱的录音，按时间倒序排。',
    },
    {
      target: 'profile-stats',
      title: '一眼看总量',
      content: '录了多少遍、累计多久、占多大空间，以及有评分那几遍的平均命中率。',
    },
    {
      target: 'profile-recordings',
      title: '回听与导出',
      content: '「试听」当场听；「导出」把这一遍存成文件——换设备或想长期留存都靠它，'
        + '因为录音只在这台设备的浏览器里，清缓存就没了。',
    },
    {
      target: 'profile-clear',
      title: '随时清空',
      content: '录音从不上传，删不删你说了算。要给指挥听，得回「练习反馈」页单独提交。',
    },
  ],
  member: [
    {
      title: '团员跟练界面',
      content: '这里是分声部跟练的主界面，跟着引导认识每个区域。',
    },
    {
      target: 'part-pills',
      title: '先选你的声部',
      content: '选好声部（女高／女低／男高／男低），系统只针对你这一条线陪练和侦错。',
    },
    {
      target: 'score',
      title: '乐谱区',
      content: '点任意小节可定位播放；按住 Shift 依次点两个小节，就设好了循环区间，用来反复攻难点。',
    },
    {
      target: 'transport',
      title: '播放与跟唱',
      content: '先播伴奏跟练；点「开始跟唱」开麦，AI 按乐句标出音准、起唱与节奏问题。戴蓝牙耳机请先做一次「延迟校准」，否则判定会整体偏晚。',
    },
    {
      target: 'guide-level',
      title: '引导三档渐撤',
      content: '全引导 → 弱引导 → 无引导，逐步撤掉提示。无引导下命中 ≥70% 才算通过复测——撤掉引导还唱得准，才是真学会了。',
    },
    {
      target: 'mixer',
      title: '混音台',
      content: '自己声部、其他声部、伴奏的音量都能调，用来模拟真实合唱环境。对抗练习会自动调高干扰声部。',
    },
    {
      target: 'stepper',
      title: '五步闭环',
      content: '唱完自动进「练习反馈」；再做专项练习、无引导复测，最后出练习报告。点步骤可以直接切换。',
    },
  ],
  conductor: [
    {
      title: '指挥端看板',
      content: '这里汇总全团练习数据，帮你把排练时间花在真正的薄弱处。',
    },
    {
      target: 'cond-stats',
      title: '全团概览',
      content: '上报团员数、覆盖曲目与薄弱点数量，一眼看清这周练成什么样。',
    },
    {
      target: 'piece-select',
      title: '选择曲目',
      content: '切换曲目，下面的热力图和录音列表跟着换。',
    },
    {
      target: 'heatmap',
      title: '声部 × 小节热力图',
      content: '颜色越深说明那一格问题越集中。点格子能看该团员该小节的具体问题——排练直接从深色格子开始。',
    },
    {
      target: 'recordings-list',
      title: '团员录音',
      content: '试听团员自愿提交的跟唱录音。检测覆盖不到的问题（音色、咬字、情绪），靠你的耳朵。',
    },
  ],
};

let active: { steps: TourStep[]; index: number; tourId: string } | null = null;
let root: HTMLElement | null = null;

/** 这套引导看过了吗（看完或跳过都算） */
export function tourSeen(tourId: string): boolean {
  try {
    return localStorage.getItem(SEEN_KEY(tourId)) !== null;
  } catch {
    return false;
  }
}

function markSeen(tourId: string, completed: boolean): void {
  try {
    localStorage.setItem(SEEN_KEY(tourId), completed ? 'done' : 'skipped');
  } catch {
    /* 隐私模式存不了：这次能看就行，下次再弹一遍也无妨 */
  }
}

export function endTour(completed = false): void {
  if (active) markSeen(active.tourId, completed);
  active = null;
  if (settleTimer !== null) {
    clearTimeout(settleTimer);
    settleTimer = null;
  }
  root?.remove();
  root = null;
  document.removeEventListener('keydown', onKey);
  window.removeEventListener('scroll', reposition, true);
  window.removeEventListener('resize', reposition);
}

/** 用户自己滚页面/转屏时，框要跟着目标走。 */
function reposition(): void {
  if (!active) return;
  const step = active.steps[active.index];
  const target = step.target ? document.getElementById(step.target) : null;
  if (target && target.offsetParent !== null) paint(step, target);
}

function onKey(e: KeyboardEvent): void {
  if (!active) return;
  if (e.key === 'Escape') endTour(false);
  else if (e.key === 'ArrowRight' || e.key === 'Enter') next();
  else if (e.key === 'ArrowLeft') prev();
}

function next(): void {
  if (!active) return;
  if (active.index >= active.steps.length - 1) endTour(true);
  else {
    active.index += 1;
    render();
  }
}

function prev(): void {
  if (!active || active.index === 0) return;
  active.index -= 1;
  render();
}

/**
 * 开始一套引导。
 * @param force true=用户主动点「新手指南」，看过也要再放一遍
 */
export function startTour(tourId: string, force = false): void {
  const steps = TOURS[tourId];
  if (!steps || steps.length === 0) return;
  if (!force && tourSeen(tourId)) return;
  endTour(false); // 换一套之前先收掉旧的（不覆盖已看标记：endTour 会把旧的记成看过）
  active = { steps, index: 0, tourId };
  document.addEventListener('keydown', onKey);
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);
  render();
}

/** 滚动结束后的重定位定时器（smooth 滚动没有同步的结束点） */
let settleTimer: ReturnType<typeof setTimeout> | null = null;

function render(): void {
  if (!active) return;
  const step = active.steps[active.index];
  const target = step.target ? document.getElementById(step.target) : null;
  // 目标藏着（比如那一步的面板没展开）就退化成居中卡片，不要指着空气
  const visible = target !== null && target.offsetParent !== null;

  root?.remove();
  root = document.createElement('div');
  root.className = 'tour-root';

  if (visible && target) {
    // 关键：用**瞬时**滚动，不用 smooth。
    // smooth 是异步的，滚动还在进行时量到的是旧坐标，框就会停在错位置上（原型靠
    // 一个 420ms 的重测打补丁）；而且那段动画本身就是用户感到的"延迟"。
    // 瞬时滚动返回时 rect 已经是最终值，测量即准、点下一步即到位。
    if (!inComfortableView(target)) target.scrollIntoView({ block: 'center', behavior: 'auto' });
    paint(step, target);
    // 兜底重测一次：字体/图片/谱面回流会让位置再动一点点
    if (settleTimer !== null) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      settleTimer = null;
      if (active) paint(step, target);
    }, 80);
  } else {
    const dim = document.createElement('div');
    dim.className = 'tour-dim';
    root.append(dim, bubble(step, { centered: true }));
  }
  document.body.append(root);
}

/** 目标已经在视野中间大半区域内就别滚了——不必要的滚动就是那种"晃一下"的延迟感。 */
function inComfortableView(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  const margin = window.innerHeight * 0.12;
  return r.top >= margin && r.bottom <= window.innerHeight - margin;
}

/** 按目标当前位置画（或更新）聚光罩与气泡。可反复调用。 */
function paint(step: TourStep, target: HTMLElement): void {
  if (!root) return;
  const r = target.getBoundingClientRect();
  const pad = 8;
  let hole = root.querySelector<HTMLElement>('.tour-spot');
  if (!hole) {
    hole = document.createElement('div');
    hole.className = 'tour-spot';
    root.append(hole);
  }
  hole.style.top = `${r.top - pad}px`;
  hole.style.left = `${r.left - pad}px`;
  hole.style.width = `${r.width + pad * 2}px`;
  hole.style.height = `${r.height + pad * 2}px`;

  const pos = positionFor(r);
  let box = root.querySelector<HTMLElement>('.tour-bubble');
  if (!box) {
    box = bubble(step, pos);
    root.append(box);
    return;
  }
  // 已经在的气泡只挪位置，不重建——重建会让内容闪一下
  box.classList.toggle('centered', pos.centered === true);
  box.style.top = pos.top !== undefined ? `${pos.top}px` : '';
  box.style.bottom = pos.bottom !== undefined ? `${pos.bottom}px` : '';
  box.style.left = pos.left !== undefined ? `${pos.left}px` : '';
}

interface BubblePos {
  top?: number;
  bottom?: number;
  left?: number;
  centered?: boolean;
}

/** 气泡估高（够放不下的判断用；真实高度随文案长度浮动，留够余量） */
const BUBBLE_H = 215;

/**
 * 气泡位置：下方够就放下方，否则放上方；两侧都放不下（目标很高，比如整块谱面）
 * 就居中浮在目标上——聚光罩已经把目标圈出来了，气泡盖住一点不影响理解，
 * 比溢出屏幕外看不见强。
 */
function positionFor(r: DOMRect): BubblePos {
  const width = Math.min(340, window.innerWidth - 32);
  const gap = 22;
  const left = Math.min(Math.max(r.left, 16), Math.max(16, window.innerWidth - width - 16));
  const roomBelow = window.innerHeight - r.bottom - gap;
  const roomAbove = r.top - gap;
  if (roomBelow >= BUBBLE_H) return { top: r.bottom + gap, left };
  if (roomAbove >= BUBBLE_H) return { bottom: window.innerHeight - r.top + gap, left };
  return { centered: true };
}

function bubble(step: TourStep, pos: BubblePos): HTMLElement {
  const box = document.createElement('div');
  box.className = pos.centered ? 'tour-bubble centered' : 'tour-bubble';
  if (!pos.centered) {
    if (pos.top !== undefined) box.style.top = `${pos.top}px`;
    if (pos.bottom !== undefined) box.style.bottom = `${pos.bottom}px`;
    if (pos.left !== undefined) box.style.left = `${pos.left}px`;
  }

  const head = document.createElement('div');
  head.className = 'tour-head';
  const counter = document.createElement('span');
  counter.className = 'tour-counter';
  counter.textContent = `新手引导 · ${(active?.index ?? 0) + 1} / ${active?.steps.length ?? 1}`;
  const skip = document.createElement('button');
  skip.className = 'tour-skip';
  skip.textContent = '跳过';
  skip.addEventListener('click', () => endTour(false));
  head.append(counter, skip);

  const title = document.createElement('h3');
  title.textContent = step.title;
  const body = document.createElement('p');
  body.textContent = step.content;

  const foot = document.createElement('div');
  foot.className = 'tour-foot';
  const dots = document.createElement('div');
  dots.className = 'tour-dots';
  for (let i = 0; i < (active?.steps.length ?? 0); i++) {
    const dot = document.createElement('span');
    if (i === active?.index) dot.className = 'on';
    dots.append(dot);
  }
  const btns = document.createElement('div');
  btns.className = 'tour-btns';
  if ((active?.index ?? 0) > 0) {
    const back = document.createElement('button');
    back.className = 'tour-prev';
    back.textContent = '上一步';
    back.addEventListener('click', prev);
    btns.append(back);
  }
  const go = document.createElement('button');
  go.className = 'tour-next';
  const isLast = (active?.index ?? 0) === (active?.steps.length ?? 1) - 1;
  go.textContent = isLast ? '完成' : '下一步';
  go.addEventListener('click', next);
  btns.append(go);
  foot.append(dots, btns);

  box.append(head, title, body, foot);
  return box;
}
