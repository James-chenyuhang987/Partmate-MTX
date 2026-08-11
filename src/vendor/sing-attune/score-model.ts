// Vendored from sing-attune (https://github.com/leonarduk/sing-attune), Apache-2.0.
// Modifications: types extracted from renderer.ts (whose backend-coupled class we replaced
// with a client-side parser in src/score/).

export interface NoteModel {
  midi: number;
  beat_start: number;
  duration: number;
  measure: number;
  part: string;
  lyric: string | null;
  /** MusicXML voice 编号（同行双 voice 拆分的依据）。本项目新增。 */
  voice?: string;
}

export interface TempoMark {
  beat: number;
  bpm: number;
}

export interface TimeSignature {
  beat: number;
  numerator: number;
  denominator: number;
}

export interface ScoreModel {
  title: string;
  parts: string[];
  notes: NoteModel[];
  tempo_marks: TempoMark[];
  time_signatures: TimeSignature[];
  total_beats: number;
  /** 各小节真实起拍（OMR 畸形小节会让"小节号×4"假设失效）。本项目新增。 */
  measureStartBeats?: Array<{ measure: number; beat: number }>;
}
