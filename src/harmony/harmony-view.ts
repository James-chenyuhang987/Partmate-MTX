/**
 * 和声工坊（#harmony）——对接 /harmony/ 后端（FastAPI，nginx 子路径反代）。
 *
 * 流程：上传整首歌 → 分析（分离/转谱/编排预演）→ 导演面板（用户逐段定
 * 声部/唱法/方向/回声/加厚，或让 LLM 出一版带理由的方案再改）→ 提交制作
 * （按指令重排 → AI 换声 → 混音）→ 多轨试听 + 编排可视化。
 * 生成结果不参与任何评分。
 */
import { MultiTrackPlayer, type TrackSpec } from './multitrack';
import { intervalName, summarizePlan, type PlanVoice } from './plan';

const API = '/harmony/api';

interface DirRow {
  start: number;
  end: number;
  name?: string;
  voices: number;
  h1: string;
  h2: string;
  direction: string;
  echo: boolean;
  double: boolean;
  why?: string;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
};

let player: MultiTrackPlayer | null = null;
let uiTimer: ReturnType<typeof setInterval> | null = null;
let audioCtx: AudioContext;

async function checkService(): Promise<boolean> {
  try {
    const res = await fetch(`${API}/status`);
    return res.ok;
  } catch {
    return false;
  }
}

export function initHarmonyView(ctx: AudioContext): void {
  audioCtx = ctx;
  void refreshService();
  initPicker();
  $('harmony-run').addEventListener('click', () => { void runJob(); });
  $('harmony-play').addEventListener('click', () => {
    if (!player) return;
    if (player.isPlaying) player.pause();
    else player.play();
  });
  $('harmony-stop').addEventListener('click', () => player?.stop());
  $<HTMLInputElement>('harmony-seek').addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement;
    if (player && player.duration > 0) player.seek((Number(el.value) / 1000) * player.duration);
  });
}

async function refreshService(): Promise<void> {
  const ok = await checkService();
  const box = $('harmony-service');
  box.hidden = ok;
  if (!ok) box.textContent = '和声服务暂时不可用，请稍后再试。';
  $<HTMLButtonElement>('harmony-run').disabled = !ok;
}

const setStatus = (text: string): void => { $('harmony-status').textContent = text; };

/** 选文件：点击 / 拖放 / 回车都能开，选中后立刻显示文件名——没反馈是最劝退的 */
function initPicker(): void {
  const drop = $('harmony-drop');
  const input = $<HTMLInputElement>('harmony-file');

  drop.addEventListener('click', () => input.click());
  drop.addEventListener('keydown', (e) => {
    const k = (e as KeyboardEvent).key;
    if (k === 'Enter' || k === ' ') { e.preventDefault(); input.click(); }
  });
  for (const type of ['dragenter', 'dragover']) {
    drop.addEventListener(type, (e) => { e.preventDefault(); drop.dataset.over = '1'; });
  }
  for (const type of ['dragleave', 'dragend']) {
    drop.addEventListener(type, () => { delete drop.dataset.over; });
  }
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    delete drop.dataset.over;
    const f = (e as DragEvent).dataTransfer?.files?.[0];
    if (f) { input.files = (e as DragEvent).dataTransfer!.files; showPicked(f); }
  });
  input.addEventListener('change', () => {
    const f = input.files?.[0];
    if (f) showPicked(f);
  });
  $('harmony-reset').addEventListener('click', () => {
    input.value = '';
    $('harmony-picked').hidden = true;
    $('harmony-drop').hidden = false;
    setStatus('');
  });
}

function showPicked(file: File): void {
  const mb = file.size / 1024 / 1024;
  $('harmony-filename').textContent = `${file.name}（${mb.toFixed(1)} MB）`;
  $('harmony-drop').hidden = true;
  $('harmony-picked').hidden = false;
  setStatus(mb > 60 ? '⚠ 文件超过 60MB，请换一个' : '');
  $<HTMLButtonElement>('harmony-run').disabled = mb > 60;
}

function setProgress(pct: number): void {
  const box = $('harmony-progress');
  box.hidden = pct <= 0;
  $('harmony-bar').style.width = `${Math.max(2, Math.min(100, pct))}%`;
}

async function runJob(): Promise<void> {
  const file = $<HTMLInputElement>('harmony-file').files?.[0];
  if (!file) { setStatus('先选一首歌（整首即可，自动分离人声）'); return; }
  if (file.size > 60 * 1024 * 1024) { setStatus('文件超过 60MB'); return; }
  setStatus('上传中…');
  setProgress(3);
  $<HTMLButtonElement>('harmony-run').disabled = true;
  $<HTMLButtonElement>('harmony-reset').disabled = true;
  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch(`${API}/upload`, { method: 'POST', body: fd });
    if (!res.ok) throw new Error(`上传失败（服务返回 ${res.status}）`);
    const { job } = await res.json() as { job: string };
    await poll(job);
  } catch (err) {
    setStatus(`失败：${err instanceof Error ? err.message : String(err)}`);
    setProgress(0);
    $<HTMLButtonElement>('harmony-run').disabled = false;
    $<HTMLButtonElement>('harmony-reset').disabled = false;
  }
}

/** 轮询状态机：analyzing → awaiting（导演）→ producing → done */
async function poll(job: string): Promise<void> {
  const startedAt = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    const res = await fetch(`${API}/job/${job}`);
    if (!res.ok) throw new Error(`查作业失败 ${res.status}`);
    const j = await res.json() as { state: string; stage?: number; total?: number; label?: string };
    const mins = ((Date.now() - startedAt) / 60000).toFixed(1);
    const frac = (j.stage ?? 0) / (j.total ?? 4);
    if (j.state === 'analyzing') {
      setProgress(5 + frac * 45);
      setStatus(`分析中：${j.label ?? ''}（已 ${mins} 分钟，通常 3–5 分钟）`);
    } else if (j.state === 'producing') {
      setProgress(50 + frac * 48);
      setStatus(`制作中：${j.label ?? ''}（已 ${mins} 分钟）`);
    } else if (j.state === 'awaiting') {
      setProgress(50);
      setStatus('分析完成 — 请在下方导演你的和声');
      await showDirector(job);
      return;
    } else if (j.state === 'done') {
      setProgress(100);
      setStatus('制作完成 — 正在加载音轨');
      await showResult(job);
      return;
    } else if (j.state === 'failed') throw new Error('处理失败，请换一首歌试试');
  }
}

// ---------- 导演面板 ----------

const STYLES: Record<string, string> = { full: '整句', tails: '句尾', off: '关' };
const DIRS: Record<string, string> = { below: '下方', above: '上方', mixed: '混合' };

function rowEl(r: DirRow): HTMLElement {
  const div = document.createElement('div');
  div.className = 'hm-dir-row';
  div.dataset.s = String(r.start);
  div.dataset.e = String(r.end);
  const sel = (opts: string[], val: string | number, labels?: Record<string, string>): string =>
    `<select>${opts.map((o) => `<option value="${o}"${String(o) === String(val) ? ' selected' : ''}>${labels?.[o] ?? o}</option>`).join('')}</select>`;
  div.innerHTML = `
    <b>${Math.round(r.start)}–${Math.round(r.end)}s</b>
    <label>声部 ${sel(['0', '1', '2', '3'], r.voices)}</label>
    <label>高声部 ${sel(Object.keys(STYLES), r.h1, STYLES)}</label>
    <label>低声部 ${sel(Object.keys(STYLES), r.h2, STYLES)}</label>
    <label>方向 ${sel(Object.keys(DIRS), r.direction, DIRS)}</label>
    <label><input type="checkbox" ${r.echo ? 'checked' : ''}> 回声</label>
    <label><input type="checkbox" ${r.double ? 'checked' : ''}> 加厚</label>`;
  if (r.why) {   // LLM 文本是不可信内容，textContent 挂载防 XSS
    const why = document.createElement('p');
    why.className = 'hm-why';
    why.textContent = `💡 ${r.why}`;
    div.append(why);
  }
  return div;
}

async function showDirector(job: string): Promise<void> {
  const card = $('harmony-direct');
  card.hidden = false;
  const rowsBox = $('harmony-direct-rows');
  const res = await fetch(`${API}/job/${job}/direction`);
  const { sections } = await res.json() as { sections: DirRow[] };
  render(sections);

  function render(rows: DirRow[]): void {
    rowsBox.innerHTML = '';
    for (const r of rows) rowsBox.append(rowEl(r));
  }

  const aiBtn = $<HTMLButtonElement>('harmony-ai');
  const goBtn = $<HTMLButtonElement>('harmony-produce');
  aiBtn.onclick = async (): Promise<void> => {
    aiBtn.disabled = true;
    aiBtn.textContent = 'AI 思考中…';
    try {
      const r = await fetch(`${API}/job/${job}/ai`, { method: 'POST' });
      if (!r.ok) throw new Error(String(r.status));
      render(((await r.json()) as { sections: DirRow[] }).sections);
    } catch {
      setStatus('AI 导演失败，可以手工编排或重试');
    } finally {
      aiBtn.disabled = false;
      aiBtn.textContent = '✨ AI 导演一版';
    }
  };
  goBtn.onclick = async (): Promise<void> => {
    goBtn.disabled = true;
    const rows = [...rowsBox.querySelectorAll<HTMLElement>('.hm-dir-row')].map((el) => {
      const sels = el.querySelectorAll('select');
      const cbs = el.querySelectorAll<HTMLInputElement>('input[type=checkbox]');
      return {
        start: Number(el.dataset.s), end: Number(el.dataset.e),
        voices: Number(sels[0].value), h1: sels[1].value, h2: sels[2].value,
        direction: sels[3].value, echo: cbs[0].checked, double: cbs[1].checked,
      };
    });
    await fetch(`${API}/job/${job}/produce`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sections: rows }),
    });
    card.hidden = true;
    goBtn.disabled = false;
    void poll(job);
  };
}

// ---------- 结果 ----------

async function showResult(job: string): Promise<void> {
  $('harmony-result').hidden = false;
  $('harmony-progress').hidden = true;
  $<HTMLButtonElement>('harmony-run').disabled = false;
  $<HTMLButtonElement>('harmony-reset').disabled = false;
  player = new MultiTrackPlayer(audioCtx, renderTransport);
  const specs: TrackSpec[] = [
    { id: 'MIX', label: '总混音', url: `${API}/job/${job}/mix`, gain: 0.9 },
    { id: 'BGV', label: '纯和声', url: `${API}/job/${job}/bgv`, gain: 0.7 },
  ];
  await player.load(specs, (done, total) => setStatus(`加载音轨 ${done}/${total}…`));
  setStatus(`完成，${player.duration.toFixed(1)} 秒`);
  renderTracks();
  renderDownloads(job);
  try {
    const res = await fetch(`${API}/job/${job}/plan`);
    if (res.ok) renderPlan((await res.json()) as PlanVoice[], player.duration);
  } catch { /* 编排卡拿不到就不显示 */ }
  if (uiTimer === null) uiTimer = setInterval(renderTransport, 200);
}

/** 下载区：成品要能带走，不然只是个在线试听玩具 */
function renderDownloads(job: string): void {
  const box = $('harmony-downloads');
  box.textContent = '';
  const items: [string, string, string][] = [
    ['mix', '⬇ 下载完整混音', '原曲 + 和声，可直接发出去'],
    ['bgv', '⬇ 下载纯和声轨', '只有和声，方便自己混'],
  ];
  for (const [kind, label, hint] of items) {
    const a = document.createElement('a');
    a.className = 'hm-dl';
    a.href = `${API}/job/${job}/${kind}`;
    a.setAttribute('download', '');
    const b = document.createElement('b');
    b.textContent = label;
    const s = document.createElement('small');
    s.textContent = hint;
    a.append(b, s);
    box.append(a);
  }
}

function renderTransport(): void {
  if (!player) return;
  const playBtn = $('harmony-play');
  // 圆钮只放图标——塞文字会顶出圆外（全站惯例见 #play-btn）
  playBtn.textContent = player.isPlaying ? '⏸' : '▶';
  playBtn.title = player.isPlaying ? '暂停' : '播放';
  playBtn.setAttribute('aria-label', playBtn.title);
  playBtn.dataset.icon = player.isPlaying ? 'pause' : 'play';
  const pos = player.position;
  const dur = player.duration;
  $('harmony-time').textContent = `${fmt(pos)} / ${fmt(dur)}`;
  const seek = $<HTMLInputElement>('harmony-seek');
  if (document.activeElement !== seek && dur > 0) seek.value = String(Math.round((pos / dur) * 1000));
  const anySolo = player.list.some((t) => t.soloed);
  for (const t of player.list) {
    const row = document.getElementById(`hm-track-${t.id}`);
    if (!row) continue;
    row.dataset.silent = String(anySolo ? !t.soloed : t.muted);
  }
}

const fmt = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function renderTracks(): void {
  const box = $('harmony-tracks');
  box.innerHTML = '';
  if (!player) return;
  for (const t of player.list) {
    const row = document.createElement('div');
    row.className = 'hm-track';
    row.id = `hm-track-${t.id}`;

    const label = document.createElement('b');
    label.textContent = t.label;
    if (!t.ready) {
      const bad = document.createElement('i');
      bad.className = 'hm-bad';
      bad.textContent = '加载失败';
      label.append(bad);
    }

    const mute = document.createElement('button');
    mute.className = 'mini';
    mute.textContent = 'M';
    mute.title = '静音这一轨';
    mute.addEventListener('click', () => { player?.toggleMute(t.id); renderTracks(); });
    if (t.muted) mute.dataset.on = '1';

    const solo = document.createElement('button');
    solo.className = 'mini';
    solo.textContent = 'S';
    solo.title = '只听这一轨';
    solo.addEventListener('click', () => { player?.toggleSolo(t.id); renderTracks(); });
    if (t.soloed) solo.dataset.on = '1';

    const fader = document.createElement('input');
    fader.type = 'range';
    fader.min = '0';
    fader.max = '1';
    fader.step = '0.02';
    fader.value = String(t.gain);
    fader.addEventListener('input', () => player?.setGain(t.id, Number(fader.value)));

    row.append(label, mute, solo, fader);
    box.append(row);
  }
  renderTransport();
}

/** 编排卡：覆盖率 + 音程分布 + 时间轴条 */
function renderPlan(plan: PlanVoice[], totalSec: number): void {
  const box = $('harmony-plan');
  box.innerHTML = '';
  if (!plan || plan.length === 0) { box.hidden = true; return; }
  box.hidden = false;
  const { voices, totalSec: span } = summarizePlan(plan, totalSec);
  for (const v of voices) {
    const card = document.createElement('div');
    card.className = 'hm-voice';

    const head = document.createElement('div');
    head.className = 'hm-voice-head';
    const name = document.createElement('b');
    name.textContent = v.name;
    const cov = document.createElement('span');
    cov.textContent = `覆盖 ${Math.round(v.coverage * 100)}% · 发声 ${v.voicedSec}s`;
    head.append(name, cov);

    const strip = document.createElement('div');
    strip.className = 'hm-strip';
    strip.title = '这个声部在什么时候唱（横轴是时间）';
    for (const s of v.segments) {
      if (span <= 0) break;
      const seg = document.createElement('i');
      seg.style.left = `${(s.from / span) * 100}%`;
      seg.style.width = `${Math.max(0.4, ((s.to - s.from) / span) * 100)}%`;
      seg.style.background = s.semitones >= 0 ? 'var(--brass)' : 'var(--accent)';
      seg.title = `${s.from.toFixed(1)}–${s.to.toFixed(1)}s · ${intervalName(s.semitones)}`;
      strip.append(seg);
    }

    const ivs = document.createElement('p');
    ivs.className = 'hm-intervals';
    ivs.textContent = v.intervals.length > 0
      ? `音程：${v.intervals.slice(0, 4).map((i) => `${intervalName(i.semitones)} ${i.seconds}s`).join(' · ')}`
      : '这一遍整段没唱';

    card.append(head, strip, ivs);
    box.append(card);
  }
}
