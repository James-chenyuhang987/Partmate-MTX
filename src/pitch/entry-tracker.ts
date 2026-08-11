/**
 * 进入检测（提案检测管线：节奏维度）。
 *
 * 进入音 = 曲首第一个音，或与前一音之间有休止（间隔 ≥ GAP_BEATS）的音。
 * 起音时刻 = f0 进入目标 ±1 半音区间的首帧（置信度达标）。
 * 判定：|起音 − 应进入| ≤ 150ms 准确；早于 150ms 抢拍；晚于 150ms 滞后；
 * 搜索窗内始终没进入 = 漏进。
 *
 * 时间域与 PhraseSummaryTracker 一致：倍速归一化毫秒（frame.t）。
 * 帧的八度归一由调用方完成（与音准判定同源）。
 */
import type { NoteModel, TempoMark } from '../vendor/sing-attune/score-model';
import type { PitchFrame } from '../vendor/sing-attune/pitch-frame';
import { beatToSeconds } from '../vendor/sing-attune/engine';
import { SCORING } from '../scoring/dictionary';

/** 与前音间隔达到该拍数即视为"休止后进入" */
export const GAP_BEATS: number = SCORING.entry.gapBeats;
export const ENTRY_TOLERANCE_MS: number = SCORING.entry.toleranceMs;
/** 起音搜索窗（相对应进入时刻） */
const WINDOW_BEFORE_MS = SCORING.entry.windowBeforeMs;
const WINDOW_AFTER_MS = SCORING.entry.windowAfterMs;
const PITCH_TOLERANCE_SEMITONES = SCORING.entry.pitchToleranceSemitones;
const MIN_CONF = SCORING.entry.minConf;

export type EntryVerdict = 'ok' | 'early' | 'late' | 'missed';

export interface EntryResult {
  note: NoteModel;
  expectedMs: number;
  /** 实际起音（归一化 ms）；漏进为 null */
  actualMs: number | null;
  deviationMs: number | null;
  verdict: EntryVerdict;
}

interface PendingEntry {
  /** 同一时刻的全部合法进入音（临时分支 divisi：唱中任一条线都算进入） */
  candidates: NoteModel[];
  /** 实际匹配上的那条线（结果里报它；漏进时报第一条） */
  matched: NoteModel | null;
  expectedMs: number;
  onsetMs: number | null;
}

/** 从声部音符里找出所有进入音（曲首 + 休止后）。 */
export function findEntryNotes(notes: NoteModel[], gapBeats = GAP_BEATS): NoteModel[] {
  const sorted = [...notes].sort((a, b) => a.beat_start - b.beat_start);
  const entries: NoteModel[] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i === 0) {
      entries.push(sorted[i]);
      continue;
    }
    const prev = sorted[i - 1];
    const gap = sorted[i].beat_start - (prev.beat_start + prev.duration);
    if (gap >= gapBeats) entries.push(sorted[i]);
  }
  return entries;
}

function verdictOf(deviationMs: number | null): EntryVerdict {
  if (deviationMs === null) return 'missed';
  if (deviationMs < -ENTRY_TOLERANCE_MS) return 'early';
  if (deviationMs > ENTRY_TOLERANCE_MS) return 'late';
  return 'ok';
}

export class EntryTracker {
  private pending: PendingEntry[];

  constructor(notes: NoteModel[], tempoMarks: TempoMark[]) {
    // 进入拍来自 findEntryNotes；但候选音要取全部音符里该拍的所有音——
    // divisi 分支两条线同时起，findEntryNotes 的间隔逻辑只会留下一条
    // （第二条与第一条 gap<0），各线独立建进入点又会互判"漏进"。
    // 一个进入时刻一个进入点，唱中任一条线都算进入。
    const key = (beat: number): number => Math.round(beat * 1024);
    const byBeat = new Map<number, NoteModel[]>();
    for (const note of notes) {
      const group = byBeat.get(key(note.beat_start));
      if (group) group.push(note);
      else byBeat.set(key(note.beat_start), [note]);
    }
    const entryBeats = [...new Set(findEntryNotes(notes).map((n) => key(n.beat_start)))];
    this.pending = entryBeats.map((beatKey) => {
      const candidates = byBeat.get(beatKey) as NoteModel[];
      return {
        candidates,
        matched: null,
        expectedMs: beatToSeconds(candidates[0].beat_start, tempoMarks, 1) * 1000,
        onsetMs: null,
      };
    });
  }

  /** 喂一帧；返回本帧后新完成判定的进入结果（按时间序）。 */
  pushFrame(frame: PitchFrame): EntryResult[] {
    for (const entry of this.pending) {
      if (entry.onsetMs !== null) continue;
      if (frame.t < entry.expectedMs - WINDOW_BEFORE_MS) continue;
      if (frame.t > entry.expectedMs + WINDOW_AFTER_MS) continue;
      if (frame.conf < MIN_CONF) continue;
      const hit = entry.candidates.find(
        (n) => Math.abs(frame.midi - n.midi) <= PITCH_TOLERANCE_SEMITONES,
      );
      if (hit) {
        entry.onsetMs = frame.t;
        entry.matched = hit;
      }
    }
    return this.drainBefore(frame.t);
  }

  /** 结束（停止/曲终）：把已过应进入时刻的都结算，没到时刻的丢弃。 */
  finalize(lastT: number): EntryResult[] {
    const due = this.pending.filter((e) => e.expectedMs <= lastT);
    this.pending = [];
    return due.map((e) => this.toResult(e));
  }

  private drainBefore(t: number): EntryResult[] {
    const done: EntryResult[] = [];
    const remaining: PendingEntry[] = [];
    for (const entry of this.pending) {
      const windowClosed = t > entry.expectedMs + WINDOW_AFTER_MS;
      if (entry.onsetMs !== null || windowClosed) {
        done.push(this.toResult(entry));
      } else {
        remaining.push(entry);
      }
    }
    this.pending = remaining;
    return done.sort((a, b) => a.expectedMs - b.expectedMs);
  }

  private toResult(entry: PendingEntry): EntryResult {
    const deviationMs = entry.onsetMs === null ? null : entry.onsetMs - entry.expectedMs;
    return {
      note: entry.matched ?? entry.candidates[0],
      expectedMs: entry.expectedMs,
      actualMs: entry.onsetMs,
      deviationMs,
      verdict: verdictOf(deviationMs),
    };
  }
}
