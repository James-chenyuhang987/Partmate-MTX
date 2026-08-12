/**
 * 和声工坊（#harmony）——把 harmony pipeline 接进 PartMate。
 *
 * 两个项目本来是一件事的两头：PartMate 判"你唱得对不对"，harmony 生成"该唱什么"。
 * 这一页做的事：给一条主唱干声 → 自动配三声部和声 → 多轨试听 + 看编排。
 *
 * **后端暂缓**（按要求先不做）：/api/harmony 还不存在，所以这一页现在只有
 * 前端与多轨试听内核；探测不到接口就直说"后端还没接"，不假装在跑。
 * 接后端时只需实现三个接口：status / 提交作业 / 取作业与产物文件。
 * 这一页也不会拿生成的和声去改任何评分。
 */
import { MultiTrackPlayer, type TrackSpec } from './multitrack';
import { intervalName, summarizePlan, type PlanVoice } from './plan';

interface HarmonyResult {
  jobId: string;
  tracks: { id: string; label: string; url: string }[];
  plan: PlanVoice[];
  /** 服务端算出的时长（秒），用于覆盖率分母 */
  durationSec?: number;
  key?: string;
  preset?: string;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
};

let player: MultiTrackPlayer | null = null;
let uiTimer: ReturnType<typeof setInterval> | null = null;

/** 服务可用性：拿不到就说不可用，别让用户点了半天没反应 */
async function checkService(): Promise<{ ok: boolean; reason?: string }> {
  try {
    const res = await fetch('/api/harmony/status');
    // 后端还没做，未知 /api 路径的回应是 404 还是 500 对用户没意义——一律当作"没接"
    if (!res.ok) return { ok: false, reason: '后端还没接' };
    const data = await res.json() as { available: boolean; reason?: string };
    return { ok: data.available, reason: data.reason };
  } catch {
    return { ok: false, reason: '后端还没接' };
  }
}

export function initHarmonyView(ctx: AudioContext): void {
  void refreshService();

  $('harmony-run').addEventListener('click', () => { void runJob(ctx); });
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
  const { ok, reason } = await checkService();
  const box = $('harmony-service');
  box.hidden = ok;
  if (!ok) {
    box.textContent = reason === '后端还没接'
      ? '和声生成的后端还没接上——这一页的界面与多轨试听内核已经就绪，接上 harmony pipeline 后即可生成。'
      : `和声生成暂时不可用：${reason ?? '未知原因'}。`;
  }
  $<HTMLButtonElement>('harmony-run').disabled = !ok;
}

function setStatus(text: string): void {
  $('harmony-status').textContent = text;
}

async function runJob(ctx: AudioContext): Promise<void> {
  const input = $<HTMLInputElement>('harmony-file');
  const file = input.files?.[0];
  if (!file) {
    setStatus('先选一条主唱干声（越干净越好——伴奏会让转谱整段错）');
    return;
  }
  const key = $<HTMLInputElement>('harmony-key').value.trim() || 'auto';
  const preset = $<HTMLSelectElement>('harmony-preset').value;
  const humanize = $<HTMLInputElement>('harmony-humanize').checked;

  setStatus('上传中…');
  $<HTMLButtonElement>('harmony-run').disabled = true;
  try {
    const res = await fetch(`/api/harmony?key=${encodeURIComponent(key)}&preset=${encodeURIComponent(preset)}&humanize=${humanize ? 1 : 0}`, {
      method: 'POST',
      headers: { 'content-type': file.type || 'application/octet-stream', 'x-filename': encodeURIComponent(file.name) },
      body: file,
    });
    if (!res.ok) throw new Error(`服务返回 ${res.status}：${(await res.text()).slice(0, 200)}`);
    const { jobId } = await res.json() as { jobId: string };
    // 轮询：整轨移调按 pipeline 的说法是每个半音数一次全轨渲染，几分钟很正常，
    // 同步等必然被 Cloudflare 的 ~100s 代理超时掐掉（OMR 就是这么踩过的）
    const result = await pollJob(jobId);
    setStatus(`生成完成（调性 ${result.key ?? key} · ${result.preset ?? preset}）——正在加载音轨`);
    await showResult(ctx, result);
  } catch (err) {
    setStatus(`生成失败：${err instanceof Error ? err.message : String(err)}`);
  } finally {
    void refreshService();
  }
}

/** 轮询作业到出结果；每 3 秒问一次，报进度让用户知道还在跑。 */
async function pollJob(jobId: string): Promise<HarmonyResult> {
  const startedAt = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 3000));
    const res = await fetch(`/api/harmony/job?id=${encodeURIComponent(jobId)}`);
    if (!res.ok) throw new Error(`查作业失败：${res.status}`);
    const job = await res.json() as HarmonyResult & { status: string; error?: string; queued?: number };
    const mins = ((Date.now() - startedAt) / 60000).toFixed(1);
    if (job.status === 'done') return job;
    if (job.status === 'error') throw new Error(job.error ?? '未知错误');
    setStatus(job.status === 'queued'
      ? `排队中（前面还有 ${job.queued ?? 0} 个）…已等 ${mins} 分钟`
      : `正在配和声…已跑 ${mins} 分钟（整轨移调较慢，可以先去做别的）`);
  }
}

async function showResult(ctx: AudioContext, result: HarmonyResult): Promise<void> {
  $('harmony-result').hidden = false;
  player = new MultiTrackPlayer(ctx, renderTransport);
  const specs: TrackSpec[] = result.tracks.map((t) => ({
    ...t,
    // MIX 默认开着听整体，单声部默认小一点，避免一上来糊成一团
    gain: t.id === 'MIX' ? 0.9 : 0.7,
  }));
  await player.load(specs, (done, total) => setStatus(`加载音轨 ${done}/${total}…`));
  setStatus(`共 ${result.tracks.length} 条音轨，${player.duration.toFixed(1)} 秒`);
  renderTracks();
  renderPlan(result.plan, result.durationSec ?? player.duration);
  if (uiTimer === null) uiTimer = setInterval(renderTransport, 200);
}

function renderTransport(): void {
  if (!player) return;
  $('harmony-play').textContent = player.isPlaying ? '⏸ 暂停' : '▶ 播放';
  const pos = player.position;
  const dur = player.duration;
  $('harmony-time').textContent = `${fmt(pos)} / ${fmt(dur)}`;
  const seek = $<HTMLInputElement>('harmony-seek');
  if (document.activeElement !== seek && dur > 0) seek.value = String(Math.round((pos / dur) * 1000));
  // 各轨的按钮状态跟着走（独听时其他轨变灰）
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

/** 编排卡：覆盖率 + 音程分布 + 时间轴条——README 自检表看的就是这两项 */
function renderPlan(plan: PlanVoice[], totalSec: number): void {
  const box = $('harmony-plan');
  box.innerHTML = '';
  if (!plan || plan.length === 0) {
    box.hidden = true;
    return;
  }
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
      // 上方和声偏暖、下方偏冷，一眼看出这条线在主唱之上还是之下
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
