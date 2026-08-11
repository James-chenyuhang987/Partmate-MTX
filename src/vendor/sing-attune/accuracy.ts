// Vendored from sing-attune (https://github.com/leonarduk/sing-attune), Apache-2.0.
// Modifications: import paths flattened; see NOTICE.
import type { NoteModel } from './score-model';
import { SCORING } from '../../scoring/dictionary';

export type DotColor = 'green' | 'amber' | 'red' | 'grey';
export type CentsBand = 'green' | 'amber' | 'red';

// 口径统一取自评分字典（本项目新增）；导出名保持上游兼容
export const GREEN_CENTS_THRESHOLD: number = SCORING.pitch.greenCents;
export const AMBER_CENTS_THRESHOLD: number = SCORING.pitch.amberCents;
export const MIN_CONFIDENCE_FOR_DOT: number = SCORING.pitch.dotMinConf;
export const MIN_CONFIDENCE_FOR_SUMMARY: number = SCORING.pitch.summaryMinConf;

/**
 * 该拍所有在响的参考音（临时分支 divisi 会让同一拍有 2 个合法参考音）。
 * 二分找到最后一个起拍 ≤ beat 的音，再向前有限回看——分支的另一条线
 * 可能起得更早、时值更长（回看 16 个足够覆盖真实谱面的重叠）。
 */
export function expectedNotesAtBeat(beat: number, notes: NoteModel[]): NoteModel[] {
  if (notes.length === 0) return [];

  let lo = 0;
  let hi = notes.length - 1;
  let idx = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].beat_start <= beat) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (idx < 0) return [];
  const out: NoteModel[] = [];
  for (let i = idx; i >= 0 && i > idx - 16; i--) {
    const n = notes[i];
    if (beat >= n.beat_start && beat < n.beat_start + n.duration) out.push(n);
  }
  return out.reverse();
}

export function expectedNoteAtBeat(beat: number, notes: NoteModel[]): NoteModel | null {
  return expectedNotesAtBeat(beat, notes)[0] ?? null;
}

/**
 * 就近取参考音：分支拍上唱哪条线都算对——按唱到的音高挑最近的候选，
 * 而不是武断取一个（那会把唱另一条线的人整段判红）。
 * octaveNorm 时用八度不敏感的距离（与判定端的八度归一同一精神）。
 */
export function nearestExpectedNote(
  beat: number,
  notes: NoteModel[],
  sungMidi: number,
  octaveNorm = false,
): NoteModel | null {
  const candidates = expectedNotesAtBeat(beat, notes);
  if (candidates.length === 0) return null;
  const dist = (n: NoteModel): number => {
    const d = Math.abs(sungMidi - n.midi);
    if (!octaveNorm) return d;
    const mod = d % 12;
    return Math.min(mod, 12 - mod);
  };
  return candidates.reduce((best, n) => (dist(n) < dist(best) ? n : best));
}

export function centsOffPitch(sungMidi: number, expectedMidi: number): number {
  return (sungMidi - expectedMidi) * 100;
}

export function classifyByCents(absCents: number): CentsBand {
  if (absCents <= GREEN_CENTS_THRESHOLD) return 'green';
  if (absCents <= AMBER_CENTS_THRESHOLD) return 'amber';
  return 'red';
}

export function isWithinTolerance(absCents: number): boolean {
  return absCents <= GREEN_CENTS_THRESHOLD;
}

export function classifyPitchColor(
  sungMidi: number,
  expectedMidi: number,
  conf: number,
  confidenceThreshold = MIN_CONFIDENCE_FOR_DOT,
): DotColor {
  if (conf < confidenceThreshold) return 'grey';
  return classifyByCents(Math.abs(centsOffPitch(sungMidi, expectedMidi)));
}
