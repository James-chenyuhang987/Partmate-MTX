/**
 * 演唱回顾 — K歌式钢琴卷帘（唱后复盘，非实时）。
 *
 * 整条录音一屏画完：目标音符 = 横条（按命中率着色），你的音高 = 逐帧圆点
 * （按偏差着色），竖线 = 小节。数据来自 vendored session-recording 的
 * SessionFrame（已含 beat 与 expected_midi，无需再对齐）。
 */
import type { SessionFrame } from '../vendor/sing-attune/session-recording';
import type { NoteModel } from '../vendor/sing-attune/score-model';
import { midiToNoteName } from '../vendor/sing-attune/note-name';

const CONF_MIN = 0.55;
const PAD_SEMITONES = 2;
const GUTTER_LEFT = 34;
const GUTTER_TOP = 14;

const COLOR = {
  green: '#2e9e44',
  amber: '#e0a800',
  red: '#d33c3c',
  grey: '#9a9a9a',
  bar: { green: 'rgba(46,158,68,0.35)', amber: 'rgba(224,168,0,0.35)', red: 'rgba(211,60,60,0.30)', grey: 'rgba(150,150,150,0.25)' },
  barBorder: '#667',
  grid: 'rgba(0,0,0,0.12)',
  text: '#555',
};

function noteHitColor(hitPct: number | null): keyof typeof COLOR.bar {
  if (hitPct === null) return 'grey';
  if (hitPct >= 0.6) return 'green';
  if (hitPct >= 0.3) return 'amber';
  return 'red';
}

function frameColor(midi: number, expected: number | null): string {
  if (expected === null) return COLOR.grey;
  const cents = Math.abs(midi - expected) * 100;
  if (cents <= 50) return COLOR.green;
  if (cents <= 100) return COLOR.amber;
  return COLOR.red;
}

export function renderReview(
  canvas: HTMLCanvasElement,
  frames: SessionFrame[],
  notes: NoteModel[],
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx || notes.length === 0) return;

  const beatMaxAll = notes.reduce((m, n) => Math.max(m, n.beat_start + n.duration), 0);

  // 宽度按拍数给足（长谱在外层容器里横向滚动查看），短谱至少铺满容器
  const PX_PER_BEAT = 28;
  const containerW = canvas.parentElement?.clientWidth ?? 800;
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.max(containerW, Math.ceil(beatMaxAll * PX_PER_BEAT) + GUTTER_LEFT);
  canvas.style.width = `${cssW}px`;
  const cssH = canvas.clientHeight || 260;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const beatMax = beatMaxAll;
  const midiLo = Math.min(...notes.map((n) => n.midi)) - PAD_SEMITONES;
  const midiHi = Math.max(...notes.map((n) => n.midi)) + PAD_SEMITONES;
  const plotW = cssW - GUTTER_LEFT;
  const plotH = cssH - GUTTER_TOP;
  const x = (beat: number): number => GUTTER_LEFT + (beat / beatMax) * plotW;
  const y = (midi: number): number => GUTTER_TOP + (1 - (midi - midiLo) / (midiHi - midiLo)) * plotH;
  const rowH = plotH / (midiHi - midiLo);

  // 小节线（beats 为四分音符单位；ponytail: 4/4 写死，接入 time_signatures 时再改）
  ctx.strokeStyle = COLOR.grid;
  ctx.fillStyle = COLOR.text;
  ctx.font = '10px system-ui';
  ctx.textAlign = 'left';
  for (let beat = 0; beat <= beatMax; beat += 4) {
    ctx.beginPath();
    ctx.moveTo(x(beat), GUTTER_TOP);
    ctx.lineTo(x(beat), cssH);
    ctx.stroke();
    if (beat < beatMax) ctx.fillText(`${beat / 4 + 1}`, x(beat) + 3, GUTTER_TOP - 3);
  }

  // 音名参考线（只标 C）
  ctx.textAlign = 'right';
  for (let m = Math.ceil(midiLo); m <= midiHi; m++) {
    if (m % 12 !== 0) continue;
    ctx.beginPath();
    ctx.moveTo(GUTTER_LEFT, y(m));
    ctx.lineTo(cssW, y(m));
    ctx.stroke();
    ctx.fillText(midiToNoteName(m), GUTTER_LEFT - 4, y(m) + 3);
  }

  // 目标音符条，按该音符时段内的命中率着色
  for (const note of notes) {
    const inNote = frames.filter(
      (f) => f.beat >= note.beat_start && f.beat < note.beat_start + note.duration
        && f.conf >= CONF_MIN && f.midi !== null,
    );
    const hitPct = inNote.length === 0
      ? null
      : inNote.filter((f) => Math.abs((f.midi as number) - note.midi) * 100 <= 50).length / inNote.length;
    const key = noteHitColor(hitPct);

    const bx = x(note.beat_start);
    const bw = Math.max(2, x(note.beat_start + note.duration) - bx - 1);
    const bh = Math.max(4, rowH * 0.9);
    const by = y(note.midi) - bh / 2;
    ctx.fillStyle = COLOR.bar[key];
    ctx.strokeStyle = COLOR.barBorder;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 3);
    ctx.fill();
    ctx.stroke();
  }

  // 演唱轨迹：逐帧圆点
  for (const f of frames) {
    if (f.midi === null || f.conf < CONF_MIN) continue;
    if (f.midi < midiLo || f.midi > midiHi) continue;
    ctx.fillStyle = frameColor(f.midi, f.expected_midi);
    ctx.beginPath();
    ctx.arc(x(f.beat), y(f.midi), 1.6, 0, Math.PI * 2);
    ctx.fill();
  }
}
