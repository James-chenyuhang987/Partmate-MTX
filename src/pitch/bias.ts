/**
 * 偏向声部诊断（提案核心差异化：“你被谁带跑”）。
 *
 * 逐音符判定：取该音符时段内（conf 达标的）演唱中位音高，
 * 若偏离本声部参考 > 50 音分（先是错音），且与某个其他声部同一时刻的
 * 参考音距离 < 30 音分，则该音符“偏向”那个声部；
 * 连续 ≥ 2 个音偏向同一声部 → 输出一段“被 X 带跑”的诊断。
 *
 * 注意：演唱音高经过八度归一（向本声部），因此只能检测音域相近的
 * 相邻声部拉扯——这正是合唱里的真实场景（相隔八度的声部不会“带跑”）。
 * 刻意不做八度折叠比较：SATB 和弦里八度同音级极常见，折叠会满屏误报。
 */
import type { NoteModel } from '../vendor/sing-attune/score-model';
import type { SessionFrame } from '../vendor/sing-attune/session-recording';
import { expectedNoteAtBeat } from '../vendor/sing-attune/accuracy';
import { SCORING } from '../scoring/dictionary';

export const OWN_ERROR_CENTS: number = SCORING.bias.ownErrorCents;
export const BIAS_CENTS: number = SCORING.bias.nearOtherCents;
export const MIN_CONSECUTIVE_NOTES: number = SCORING.bias.minConsecutiveNotes;
const CONF_MIN = SCORING.bias.minConf;
const MIN_FRAMES_PER_NOTE = SCORING.bias.minFramesPerNote;

export interface BiasSpan {
  /** 被哪个声部带跑 */
  part: string;
  fromMeasure: number;
  toMeasure: number;
  noteCount: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** 每个错音偏向的声部（非错音/无偏向为 null），与 ownNotes 一一对应。 */
export function biasPerNote(
  frames: SessionFrame[],
  ownNotes: NoteModel[],
  allNotes: NoteModel[],
  ownPart: string,
): (string | null)[] {
  const otherParts = new Map<string, NoteModel[]>();
  for (const n of allNotes) {
    if (n.part === ownPart) continue;
    const list = otherParts.get(n.part) ?? [];
    list.push(n);
    otherParts.set(n.part, list);
  }
  // expectedNoteAtBeat 二分依赖有序
  for (const list of otherParts.values()) list.sort((a, b) => a.beat_start - b.beat_start);

  return ownNotes.map((note) => {
    const inNote = frames.filter(
      (f) => f.beat >= note.beat_start && f.beat < note.beat_start + note.duration
        && f.conf >= CONF_MIN && f.midi !== null,
    );
    if (inNote.length < MIN_FRAMES_PER_NOTE) return null;

    const sung = median(inNote.map((f) => f.midi as number));
    if (Math.abs(sung - note.midi) * 100 <= OWN_ERROR_CENTS) return null; // 唱对了

    const midBeat = note.beat_start + note.duration / 2;
    let best: { part: string; cents: number } | null = null;
    for (const [part, notes] of otherParts) {
      const ref = expectedNoteAtBeat(midBeat, notes);
      if (!ref) continue;
      const cents = Math.abs(sung - ref.midi) * 100;
      if (cents < BIAS_CENTS && (best === null || cents < best.cents)) {
        best = { part, cents };
      }
    }
    return best?.part ?? null;
  });
}

/** 连续 ≥2 个音偏向同一声部 → 诊断段。 */
export function analyzeBias(
  frames: SessionFrame[],
  ownNotes: NoteModel[],
  allNotes: NoteModel[],
  ownPart: string,
): BiasSpan[] {
  const sorted = [...ownNotes].sort((a, b) => a.beat_start - b.beat_start);
  const perNote = biasPerNote(frames, sorted, allNotes, ownPart);

  const spans: BiasSpan[] = [];
  let run: { part: string; start: number; end: number } | null = null;
  const flush = (): void => {
    if (run && run.end - run.start + 1 >= MIN_CONSECUTIVE_NOTES) {
      spans.push({
        part: run.part,
        fromMeasure: sorted[run.start].measure,
        toMeasure: sorted[run.end].measure,
        noteCount: run.end - run.start + 1,
      });
    }
    run = null;
  };

  perNote.forEach((part, i) => {
    if (part === null) {
      flush();
      return;
    }
    if (run && run.part === part) run.end = i;
    else {
      flush();
      run = { part, start: i, end: i };
    }
  });
  flush();
  return spans;
}
