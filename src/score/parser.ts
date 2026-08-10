/**
 * Client-side MusicXML → ScoreModel extraction.
 *
 * sing-attune obtained its ScoreModel from a Python backend (/score endpoint).
 * We replace that with a walk over OSMD's *semantic* model (osmd.Sheet) after
 * load() — OSMD has already parsed the MusicXML (and unzipped .mxl), so we get
 * beat-accurate timing for free and never touch raw XML.
 *
 * Note: we walk the semantic Sheet (SourceMeasures/VoiceEntries), NOT the
 * graphical sheet — graphical positions are for pixels, not timing.
 *
 * Coordinate system: OSMD timestamps are in whole notes; ScoreModel beats are
 * quarter-note beats, hence the *4 (unit conversion, not a 4/4 assumption).
 */
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import type { NoteModel, ScoreModel, TempoMark } from '../vendor/sing-attune/score-model';

/* OSMD's public typings don't cover every property we need (halfTone, NoteTie
 * internals, LyricsEntries dictionary), so access is deliberately defensive —
 * same style as the vendored click-seek.ts. */
type AnyObj = Record<string, any>;

function rawInstrumentName(ins: AnyObj, index: number): string {
  const name = typeof ins?.Name === 'string' ? ins.Name.trim() : '';
  return name !== '' ? name : `Part ${index + 1}`;
}

/**
 * 全部声部名（保证唯一）。OMR 识别的谱声部常常全叫 "Voice"，
 * 而整个 app 按名字过滤声部——重名会让多个声部混成一个，必须去重。
 */
export function instrumentNames(instruments: AnyObj[]): string[] {
  const seen = new Map<string, number>();
  return instruments.map((ins, i) => {
    const base = rawInstrumentName(ins, i);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base} ${count + 1}`;
  });
}

function firstLyric(entry: AnyObj): string | null {
  try {
    const dict = entry?.LyricsEntries;
    const values: AnyObj[] | undefined = dict?.values?.();
    const text = values?.[0]?.Text;
    return typeof text === 'string' && text !== '' ? text : null;
  } catch {
    return null;
  }
}

export function extractScoreModel(osmd: OpenSheetMusicDisplay): ScoreModel {
  const sheet = osmd.Sheet as unknown as AnyObj;
  if (!sheet) throw new Error('No sheet loaded');

  const instruments: AnyObj[] = Array.isArray(sheet.Instruments) ? sheet.Instruments : [];
  const parts = instrumentNames(instruments);
  const notes: NoteModel[] = [];

  instruments.forEach((ins, i) => {
    const partName = parts[i];
    for (const voice of ins.Voices ?? []) {
      for (const entry of voice.VoiceEntries ?? []) {
        // OMR 畸形条目（缺 Timestamp/Fraction 不完整）会让 OSMD 的分数运算
        // 从内部抛错（reading 'denominator'）——跳过这一条，别让一条坏数据
        // 毁掉整个模型（谱面已渲染，声部/混音台/导出全因此消失过）
        let absWhole: number;
        try {
          const container = entry?.ParentSourceStaffEntry?.VerticalContainerParent;
          const measure0 = container?.ParentMeasure;
          absWhole =
            container?.getAbsoluteTimestamp?.()?.RealValue ??
            (measure0?.AbsoluteTimestamp?.RealValue ?? 0) + (entry?.Timestamp?.RealValue ?? 0);
        } catch {
          continue;
        }
        if (!Number.isFinite(absWhole)) continue;
        const measure = entry?.ParentSourceStaffEntry?.VerticalContainerParent?.ParentMeasure;
        for (const note of entry?.Notes ?? []) {
          if (!note?.Pitch || note.isRest?.()) continue;

          // Tied notes: schedule only the tie's start note, with the summed duration.
          const tie = note.NoteTie;
          if (tie && tie.StartNote !== note) continue;
          let durWhole: number = note.Length?.RealValue ?? 0;
          if (tie && Array.isArray(tie.Notes) && tie.Notes.length > 1) {
            durWhole = tie.Notes.reduce(
              (sum: number, n: AnyObj) => sum + (n?.Length?.RealValue ?? 0),
              0,
            );
          }
          if (durWhole <= 0) continue;

          notes.push({
            midi: note.halfTone + 12, // OSMD halfTone 0 = C0 = MIDI 12
            beat_start: absWhole * 4,
            duration: durWhole * 4,
            measure: measure?.MeasureNumber ?? 0,
            part: partName,
            lyric: firstLyric(entry),
          });
        }
      }
    }
  });

  notes.sort((a, b) => a.beat_start - b.beat_start || a.part.localeCompare(b.part));

  // Tempo map: default start tempo, then one mark per in-score change.
  const defaultBpm = Number(sheet.DefaultStartTempoInBpm);
  const tempo_marks: TempoMark[] = [
    { beat: 0, bpm: Number.isFinite(defaultBpm) && defaultBpm > 0 ? defaultBpm : 120 },
  ];
  for (const m of sheet.SourceMeasures ?? []) {
    const bpm = Number(m?.TempoInBPM);
    if (!Number.isFinite(bpm) || bpm <= 0) continue;
    const beat = (m?.AbsoluteTimestamp?.RealValue ?? 0) * 4;
    const last = tempo_marks[tempo_marks.length - 1];
    if (bpm === last.bpm) continue;
    if (beat <= last.beat) tempo_marks[tempo_marks.length - 1] = { beat: last.beat, bpm };
    else tempo_marks.push({ beat, bpm });
  }

  const total_beats = notes.reduce((max, n) => Math.max(max, n.beat_start + n.duration), 0);
  const title = typeof sheet.TitleString === 'string' ? sheet.TitleString : '';

  // 小节真实起拍：直接取 SourceMeasure 的绝对时间戳——OMR 畸形小节
  // （超拍/欠拍）会让"小节号推算"失效，而全休止小节在 notes 里根本没条目
  const measureStartBeats: Array<{ measure: number; beat: number }> = [];
  for (const m of sheet.SourceMeasures ?? []) {
    const beat = m?.AbsoluteTimestamp?.RealValue;
    const measure = m?.MeasureNumber;
    if (Number.isFinite(beat) && Number.isFinite(measure)) {
      measureStartBeats.push({ measure, beat: beat * 4 });
    }
  }

  // ponytail: time_signatures unused by playback/detection; fill when a feature needs it
  return {
    title, parts, notes, tempo_marks, time_signatures: [], total_beats,
    measureStartBeats,
  };
}
