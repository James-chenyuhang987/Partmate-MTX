/**
 * 「个人项目」页 —— 本机保存的跟唱录音。
 *
 * 数据全部来自 IndexedDB（recordings-store），不经过任何服务端：换台设备就
 * 看不到，这一点必须在页面上写明，别让人以为录音在云上有备份。
 *
 * 音频用 objectURL 挂 <audio>，离开页面时统一 revoke——每条录音几 MB，
 * 反复进出页面不回收会把内存吃干净。
 */
import {
  clearTakes, deleteTake, formatBytes, formatDuration, listTakes, loadTakeBlob,
  summarizeTakes, type TakeMeta,
} from './recordings-store';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const GUIDE_CN: Record<string, string> = { full: '全引导', weak: '弱引导', none: '无引导复测' };

/** 本页发出去的 objectURL：重绘/离开时逐个回收 */
let liveUrls: string[] = [];

export function releaseProfileAudio(): void {
  for (const url of liveUrls) URL.revokeObjectURL(url);
  liveUrls = [];
}

function statCard(label: string, value: string, sub: string): HTMLElement {
  const card = document.createElement('div');
  card.className = 'stat-card';
  const l = document.createElement('span');
  l.className = 'st-label';
  l.textContent = label;
  const b = document.createElement('b');
  b.textContent = value;
  const i = document.createElement('i');
  i.textContent = sub;
  card.append(l, b, i);
  return card;
}

function whenText(at: number): string {
  return new Date(at).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

/**
 * 一条录音。音频**按需加载**：点「试听」才从库里取 Blob——列表里几十条
 * 全部预载会瞬间占掉几百 MB 内存。
 */
function takeRow(t: TakeMeta, onChanged: () => void): HTMLElement {
  const row = document.createElement('div');
  row.className = 'take-item';

  const head = document.createElement('div');
  head.className = 'take-head';
  const title = document.createElement('b');
  title.textContent = `${t.piece || '未命名曲目'} · ${t.part || '未选声部'}`;
  const meta = document.createElement('span');
  meta.className = 'take-meta';
  meta.textContent = `${whenText(t.at)} · ${GUIDE_CN[t.guideLevel] ?? t.guideLevel}`
    + ` · ${formatDuration(t.durationS)} · ${formatBytes(t.size)}`;
  head.append(title, meta);

  // 命中率是这一遍的成绩：没出复盘的那几遍诚实留白，不用 0 充数
  const score = document.createElement('span');
  score.className = 'take-score';
  if (t.within50Pct === null) {
    score.textContent = '未评分';
    score.dataset.tone = 'none';
    score.title = '这一遍没有生成复盘（唱得太短或证据不足），所以没有命中率';
  } else {
    score.textContent = `${Math.round(t.within50Pct)}%`;
    score.dataset.tone = t.within50Pct >= 85 ? 'good' : t.within50Pct >= 70 ? 'ok' : 'bad';
    score.title = '这一遍的音准命中率（每帧与谱面相差 ≤50 音分）';
  }

  const actions = document.createElement('div');
  actions.className = 'take-actions';

  const playBtn = document.createElement('button');
  playBtn.className = 'mini';
  playBtn.textContent = '▶ 试听';
  const player = document.createElement('div');
  player.className = 'take-player';
  player.hidden = true;

  playBtn.addEventListener('click', () => {
    void (async () => {
      if (!player.hidden) { // 再点一次收起（不重复取 Blob）
        player.hidden = true;
        playBtn.textContent = '▶ 试听';
        return;
      }
      playBtn.disabled = true;
      try {
        const blob = await loadTakeBlob(t.id);
        if (!blob) throw new Error('录音文件已不在本机');
        if (player.childElementCount === 0) {
          const audio = document.createElement('audio');
          audio.controls = true;
          const url = URL.createObjectURL(blob);
          liveUrls.push(url);
          audio.src = url;
          player.append(audio);
        }
        player.hidden = false;
        playBtn.textContent = '▾ 收起';
      } catch (err) {
        player.textContent = `打不开这条录音：${err instanceof Error ? err.message : err}`;
        player.hidden = false;
      } finally {
        playBtn.disabled = false;
      }
    })();
  });

  const dlBtn = document.createElement('button');
  dlBtn.className = 'mini';
  dlBtn.textContent = '⤓ 导出';
  dlBtn.title = '把这一遍存成文件（发给老师、或换设备时带走）';
  dlBtn.addEventListener('click', () => {
    void (async () => {
      const blob = await loadTakeBlob(t.id);
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const ext = t.mime.includes('mp4') ? 'm4a' : t.mime.includes('ogg') ? 'ogg' : 'webm';
      a.download = `${t.piece || '未命名'}-${t.part || '声部'}-${whenText(t.at).replace(/[/:\s]/g, '')}.${ext}`;
      a.click();
      URL.revokeObjectURL(url);
    })();
  });

  const delBtn = document.createElement('button');
  delBtn.className = 'mini';
  delBtn.textContent = '✕';
  delBtn.title = '删除这条录音（本机删除，不可恢复）';
  delBtn.addEventListener('click', () => {
    void deleteTake(t.id).then(onChanged).catch(() => { /* 删不掉就下次再说 */ });
  });

  actions.append(playBtn, dlBtn, delBtn);
  row.append(head, score, actions, player);
  return row;
}

/** 重绘整页。 */
export async function renderProfile(member: string): Promise<void> {
  releaseProfileAudio();
  $('profile-name').textContent = member || '个人项目';
  const statsBox = $('profile-stats');
  const listBox = $('profile-recordings');
  statsBox.textContent = '';
  listBox.textContent = '';

  let list: TakeMeta[];
  try {
    list = await listTakes(member);
  } catch (err) {
    const bad = document.createElement('p');
    bad.className = 'pane-empty';
    bad.textContent = `这个浏览器存不了本地录音（${err instanceof Error ? err.message : err}）——`
      + '换 Chrome/Edge/Safari 的普通窗口再试；隐私模式下浏览器会禁用本地存储。';
    listBox.append(bad);
    $<HTMLButtonElement>('profile-clear').disabled = true;
    return;
  }

  const s = summarizeTakes(list);
  statsBox.append(
    statCard('本机录音', String(s.count), s.count > 0 ? `最近 ${whenText(s.lastAt as number)}` : '还没有录音'),
    statCard('累计时长', formatDuration(s.totalSeconds), '所有跟唱之和'),
    statCard('占用空间', formatBytes(s.totalBytes), '存在这台设备上'),
    statCard(
      '平均命中',
      s.avgWithin50Pct === null ? '—' : `${Math.round(s.avgWithin50Pct)}%`,
      s.avgWithin50Pct === null ? '还没有带评分的录音' : '有评分的那几遍',
    ),
  );

  $<HTMLButtonElement>('profile-clear').disabled = list.length === 0;
  if (list.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'pane-empty';
    empty.textContent = '还没有录音——去「团员练习端」戴上耳机唱一遍，'
      + '每次跟唱都会自动存一份在这台设备上，只有你自己听得到。';
    listBox.append(empty);
    return;
  }

  const onChanged = (): void => { void renderProfile(member); };
  for (const t of list) listBox.append(takeRow(t, onChanged));
}

/** 一次性绑定（清空按钮）；由 main.ts 在启动时调用。 */
export function initProfileView(getMember: () => string): void {
  $('profile-clear').addEventListener('click', () => {
    const member = getMember();
    if (!window.confirm(`确定清空「${member}」在这台设备上的全部跟唱录音吗？删除后无法恢复。`)) return;
    void clearTakes(member).then(() => renderProfile(member)).catch(() => { /* 忽略 */ });
  });
}
