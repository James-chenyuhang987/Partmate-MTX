/**
 * 色度特征（chroma）：把音频/谱面都压成每帧 12 维音级能量向量，
 * 供 DTW 对齐用。音频侧用 Goertzel（免 FFT 依赖，48 个音各算一次）；
 * 谱面侧直接从 NoteModel 铺（无需合成音频）。
 */
import type { NoteModel, TempoMark } from '../vendor/sing-attune/score-model';
import { beatToSeconds } from '../vendor/sing-attune/engine';
import { elapsedToBeat } from '../vendor/sing-attune/timing';

export const CHROMA_HOP_S = 0.1;
const WINDOW_S = 0.09;
/** 覆盖合唱+钢琴伴奏的常用音区 C2–B5 */
const OCTAVES = [2, 3, 4, 5];

function goertzelPower(x: Float32Array, start: number, n: number, freq: number, sr: number): number {
  const w = (2 * Math.PI * freq) / sr;
  const coeff = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const s0 = x[start + i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

function normalizeL2(v: Float32Array): void {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i];
  const norm = Math.sqrt(sum);
  if (norm > 1e-9) {
    for (let i = 0; i < v.length; i++) v[i] /= norm;
  }
}

/** 音频 → chroma 帧序列（每帧已 L2 归一；静音帧为零向量）。 */
export function audioChroma(samples: Float32Array, sampleRate: number, hopS = CHROMA_HOP_S): Float32Array[] {
  const win = Math.round(sampleRate * WINDOW_S);
  const hop = Math.round(sampleRate * hopS);
  const frames: Float32Array[] = [];
  for (let start = 0; start + win <= samples.length; start += hop) {
    const c = new Float32Array(12);
    for (let pc = 0; pc < 12; pc++) {
      for (const oct of OCTAVES) {
        const midi = 12 * (oct + 1) + pc;
        const freq = 440 * 2 ** ((midi - 69) / 12);
        c[pc] += goertzelPower(samples, start, win, freq, sampleRate);
      }
    }
    normalizeL2(c);
    frames.push(c);
  }
  return frames;
}

export interface ScoreChroma {
  frames: Float32Array[];
  /** 每帧对应的谱面 beat（倍速=1 时间轴） */
  beatOfFrame: number[];
}

/** 谱面（全部声部）→ chroma 帧序列 + 帧↔beat 映射。 */
export function scoreChroma(
  notes: NoteModel[],
  tempoMarks: TempoMark[],
  totalBeats: number,
  hopS = CHROMA_HOP_S,
): ScoreChroma {
  const totalS = beatToSeconds(totalBeats, tempoMarks, 1);
  const frames: Float32Array[] = [];
  const beatOfFrame: number[] = [];
  for (let t = 0; t < totalS; t += hopS) {
    const beat = elapsedToBeat(t * 1000, 0, tempoMarks);
    const c = new Float32Array(12);
    for (const n of notes) {
      if (beat >= n.beat_start && beat < n.beat_start + n.duration) {
        c[((n.midi % 12) + 12) % 12] += 1;
      }
    }
    normalizeL2(c);
    frames.push(c);
    beatOfFrame.push(beat);
  }
  return { frames, beatOfFrame };
}
