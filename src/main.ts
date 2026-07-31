/**
 * 声伴 PartMate — Day-1 spike: 分声部跟练 + 实时音准反馈闭环。
 *
 * Wiring (all detection/playback machinery is vendored from sing-attune):
 *   MusicXML → ScoreRenderer/extractScoreModel → PlaybackEngine (per-part gains
 *   = 混音台) → ScoreCursor follows engine.currentBeat → click-to-seek.
 *   Mic → MicPitchSource (pitchy) → PitchInterpreter (live dot) +
 *   PhraseSummaryTracker (乐句级判定).
 */
import { ScoreRenderer } from './score/renderer';
import { MicPitchSource } from './pitch/mic-source';
import { PlaybackEngine, beatToSeconds } from './vendor/sing-attune/engine';
import { SoundfontLoader } from './vendor/sing-attune/soundfont';
import { ScoreCursor } from './vendor/sing-attune/cursor';
import { beatFromClick, extractMeasureHitZones } from './vendor/sing-attune/click-seek';
import { PitchInterpreter, noteKey } from './vendor/sing-attune/interpretation';
import { PhraseSummaryTracker, type PhraseSummary } from './vendor/sing-attune/phrase-summary';
import { expectedNoteAtBeat, MIN_CONFIDENCE_FOR_DOT } from './vendor/sing-attune/accuracy';
import { midiToNoteName } from './vendor/sing-attune/note-name';
import type { NoteModel, ScoreModel } from './vendor/sing-attune/score-model';
import type { ScoreCursor as ScoreCursorType } from './vendor/sing-attune/cursor';
import { ColorDebouncer } from './pitch/color-debounce';
import './style.css';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

// ── Audio graph ───────────────────────────────────────────────────────────────
const ctx = new AudioContext();
const soundfont = new SoundfontLoader();
const engine = new PlaybackEngine(ctx, soundfont);
const mic = new MicPitchSource();

let renderer: ScoreRenderer | null = null;
let cursor: ScoreCursorType | null = null;
let model: ScoreModel | null = null;
let selectedPart = '';
let partNotes: NoteModel[] = [];
let tracker: PhraseSummaryTracker | null = null;
const interpreter = new PitchInterpreter();
const dotDebouncer = new ColorDebouncer();
let rafId: number | null = null;
let countInTimer: ReturnType<typeof setTimeout> | null = null;
let lastReadoutMs = 0;

void soundfont.load(ctx).catch((err) => {
  console.warn('Soundfont unavailable — engine falls back to synth tones', err);
});

// ── Score loading ─────────────────────────────────────────────────────────────
async function loadScore(source: File | string): Promise<void> {
  const container = $('score');
  container.innerHTML = '';
  renderer = new ScoreRenderer(container);
  model = await renderer.load(source);

  const partSelect = $<HTMLSelectElement>('part-select');
  partSelect.innerHTML = '';
  for (const p of model.parts) {
    const option = document.createElement('option');
    option.value = p;
    option.textContent = p; // part names come from the uploaded file — never innerHTML
    partSelect.append(option);
  }
  selectPart(model.parts[0] ?? '');
  buildMixer();

  cursor = new ScoreCursor(renderer.osmd, model);
  engine.stop();
  engine.schedule(model.notes, model.tempo_marks, selectedPart, currentTempoMultiplier());
  $('status').textContent = `已加载《${model.title || '未命名'}》 — ${model.parts.length} 个声部，共 ${Math.ceil(model.total_beats / 4)} 小节`;
}

function selectPart(part: string): void {
  selectedPart = part;
  partNotes = model ? model.notes.filter((n) => n.part === part) : [];
  applyMixerDefaults();
}

// 混音台：engine 自带 per-part GainNode，这里只是暴露滑杆
function buildMixer(): void {
  const mixer = $('mixer');
  mixer.innerHTML = '';
  if (!model) return;
  for (const part of model.parts) {
    const row = document.createElement('label');
    row.className = 'mixer-row';
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '1';
    slider.step = '0.05';
    slider.dataset.part = part;
    slider.addEventListener('input', () => engine.setPartGain(part, Number(slider.value)));
    row.append(`${part} `, slider);
    mixer.append(row);
  }
  applyMixerDefaults();
}

/** 默认配比：自己的声部突出，其余压低（提案的"我的声部突出"档）。 */
function applyMixerDefaults(): void {
  document.querySelectorAll<HTMLInputElement>('#mixer input').forEach((slider) => {
    const part = slider.dataset.part ?? '';
    const gain = part === selectedPart ? 1 : 0.35;
    slider.value = String(gain);
    engine.setPartGain(part, gain);
  });
}

// ── Transport ─────────────────────────────────────────────────────────────────
function currentTempoMultiplier(): number {
  return Number($<HTMLInputElement>('tempo').value);
}

/** 预备拍咔哒声：短促方波，首拍重音（高五度）。 */
function clickTone(at: number, accent: boolean): void {
  const osc = ctx.createOscillator();
  osc.type = 'square';
  osc.frequency.value = accent ? 1568 : 1046; // G6 / C6
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.25, at);
  gain.gain.exponentialRampToValueAtTime(0.001, at + 0.08);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(at);
  osc.stop(at + 0.09);
}

function cancelCountIn(): void {
  if (countInTimer !== null) {
    clearTimeout(countInTimer);
    countInTimer = null;
  }
}

function play(): void {
  if (!model || !cursor || engine.playing || countInTimer !== null) return;
  if (ctx.state === 'suspended') void ctx.resume();

  // 预备拍：一小节 4 拍，速度与当前倍速一致。engine.play() 自带 0.1s 调度
  // 偏移（SCHEDULE_OFFSET_S），与首拍 t0 的 0.1s 对齐，正拍无缝衔接。
  const bpm = (model.tempo_marks[0]?.bpm ?? 120) * currentTempoMultiplier();
  const spbS = 60 / bpm;
  const t0 = ctx.currentTime + 0.1;
  for (let i = 0; i < 4; i++) clickTone(t0 + i * spbS, i === 0);
  $('status').textContent = '预备拍…';

  countInTimer = setTimeout(() => {
    countInTimer = null;
    if (!model || !cursor) return;
    engine.schedule(model.notes, model.tempo_marks, selectedPart, currentTempoMultiplier());
    tracker = new PhraseSummaryTracker(partNotes, model.tempo_marks);
    interpreter.reset();
    dotDebouncer.reset();
    $('phrases').innerHTML = '';
    engine.play(engine.startBeat);
    cursor.osmd.cursor.show();
    $('status').textContent = '';
    tick();
  }, 4 * spbS * 1000);
}

function tick(): void {
  if (!engine.playing || !cursor) return;
  cursor.seekToBeat(engine.currentBeat);
  rafId = requestAnimationFrame(tick);
}

function pause(): void {
  cancelCountIn();
  engine.pause();
  if (rafId !== null) cancelAnimationFrame(rafId);
}

function stop(): void {
  cancelCountIn();
  engine.stop();
  if (rafId !== null) cancelAnimationFrame(rafId);
  cursor?.stop();
}

// ── Click-to-seek（访谈用户点名要的"一键定位"）────────────────────────────────
$('score').addEventListener('click', (event) => {
  if (!renderer || !cursor) return;
  const svg = $('score').querySelector('svg');
  const ctm = svg?.getScreenCTM();
  if (!svg || !ctm) return;
  const point = svg.createSVGPoint();
  point.x = event.clientX;
  point.y = event.clientY;
  const local = point.matrixTransform(ctm.inverse());
  // OSMD 渲染的 SVG 用户坐标 = 版刻单位 × unitInPixels(10) × Zoom；
  // 而 hit zones 的 boundingBox 用的是版刻单位，这里除回去。
  const scale = 10 * (renderer.osmd.Zoom || 1);
  const beat = beatFromClick(extractMeasureHitZones(renderer.osmd), local.x / scale, local.y / scale);
  if (beat === null) return;
  engine.seekToBeat(beat);
  cursor.seekToBeat(beat);
  $('status').textContent = `定位到第 ${Math.floor(beat / 4) + 1} 小节`;
});

// ── 跟唱检测 ──────────────────────────────────────────────────────────────────
/** 八度归一：取距参考音最近的八度（男声高/低八度记谱补偿，提案判定规则）。 */
function octaveNormalize(midi: number, refMidi: number): number {
  return midi + 12 * Math.round((refMidi - midi) / 12);
}

async function toggleMic(): Promise<void> {
  const btn = $<HTMLButtonElement>('mic-btn');
  if (mic.running) {
    mic.stop();
    btn.textContent = '开始跟唱';
    return;
  }

  // t 域：把 currentBeat 反解为"倍速=1 时的播放毫秒"，这样 tracker 内部的
  // elapsedToBeat 在任何变速下都还原出同一个 beat。
  const getTimeMs = (): number | null => {
    if (!engine.playing || !model) return null;
    return beatToSeconds(engine.currentBeat, model.tempo_marks, 1) * 1000;
  };

  await mic.start(ctx, getTimeMs, (frame) => {
    const beat = engine.currentBeat;
    const expected = expectedNoteAtBeat(beat, partNotes);
    const useOctaveNorm = $<HTMLInputElement>('octave-norm').checked;
    const midi = expected && useOctaveNorm && frame.conf >= MIN_CONFIDENCE_FOR_DOT
      ? octaveNormalize(frame.midi, expected.midi)
      : frame.midi;

    // Live dot：颜色经 3 帧去抖，文字限频 150ms，消除逐帧闪跳
    const dot = $('live-dot');
    const readout = $('live-note');
    const throttleOk = performance.now() - lastReadoutMs >= 150;
    if (expected) {
      const out = interpreter.processFrame({
        t: frame.t,
        midi,
        conf: frame.conf,
        expectedMidi: expected.midi,
        expectedNoteKey: noteKey(expected.beat_start, expected.midi, expected.part),
        confidenceThreshold: MIN_CONFIDENCE_FOR_DOT,
      });
      dot.dataset.color = dotDebouncer.push(out.color);
      if (throttleOk) {
        lastReadoutMs = performance.now();
        const cents = Math.round((out.filteredMidi - expected.midi) * 100);
        readout.textContent = frame.conf >= MIN_CONFIDENCE_FOR_DOT
          ? `唱 ${midiToNoteName(out.filteredMidi)} / 应唱 ${midiToNoteName(expected.midi)} (${cents >= 0 ? '+' : ''}${cents} 音分)`
          : '…';
      }
    } else {
      dot.dataset.color = dotDebouncer.push('grey');
      if (throttleOk) {
        lastReadoutMs = performance.now();
        readout.textContent = frame.conf >= MIN_CONFIDENCE_FOR_DOT ? midiToNoteName(midi) : '…';
      }
    }

    // 乐句级汇总
    if (tracker && expected) {
      for (const summary of tracker.pushFrame({ t: frame.t, midi, conf: frame.conf })) {
        renderPhraseSummary(summary);
      }
    }
  });
  btn.textContent = '停止跟唱';
}

function renderPhraseSummary(summary: PhraseSummary): void {
  const li = document.createElement('li');
  const notes = summary.noteSummaries
    .map((n) => {
      const mark = n.badge === 'green' ? '✓' : n.badge === 'amber' ? '~' : '✗';
      const dir = n.direction === 'flat' ? '↓偏低' : n.direction === 'sharp' ? '↑偏高' : '';
      return `${n.label}${mark}${dir}`;
    })
    .join(' ');
  li.textContent = `乐句 ${summary.phraseId}：命中 ${summary.withinTolerancePct.toFixed(0)}% — ${notes}`;
  $('phrases').prepend(li);
}

// ── UI events ─────────────────────────────────────────────────────────────────
$<HTMLInputElement>('file-input').addEventListener('change', (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (file) void loadScore(file).catch((err) => { $('status').textContent = `加载失败：${err}`; });
});
$('sample-btn').addEventListener('click', () => {
  void loadScore('/scores/sample-satb.musicxml').catch((err) => { $('status').textContent = `加载失败：${err}`; });
});
$('part-select').addEventListener('change', (e) => {
  selectPart((e.target as HTMLSelectElement).value);
  engine.selectPart(selectedPart);
});
$('play-btn').addEventListener('click', play);
$('pause-btn').addEventListener('click', pause);
$('stop-btn').addEventListener('click', stop);
$<HTMLInputElement>('tempo').addEventListener('input', () => {
  const m = currentTempoMultiplier();
  $('tempo-label').textContent = `${Math.round(m * 100)}%`;
  engine.setTempoMultiplier(m);
});
$('mic-btn').addEventListener('click', () => { void toggleMic(); });
