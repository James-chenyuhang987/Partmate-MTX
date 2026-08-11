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
            voice: String((voice as AnyObj)?.VoiceId ?? ''),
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
  // 注意返回原始物理声部——折叠/拆分等后处理由调用方走 applyPartHints
  return {
    title, parts, notes, tempo_marks, time_signatures: [], total_beats,
    measureStartBeats,
  };
}

/** 用户给的识别提示（扫描前的小问题）。 */
export interface PartHints {
  /** 预期人声声部数；null = 自动（不折叠） */
  vocalParts: number | null;
}

/**
 * 模型后处理总入口：先按提示折叠"逻辑声部漂移"（divisi 段落让 Audiveris
 * 把 2 声部认成 4 个），再做同行双音拆分。所有加载路径统一走这里。
 */
export function applyPartHints(model: ScoreModel, hints?: PartHints): ScoreModel {
  const folded = hints?.vocalParts ? foldParts(model, hints.vocalParts) : model;
  return splitDoubledParts(folded);
}

// ── 同行双音拆分（闭式合唱谱：SA/TB 挤一行，双音记谱）───────────────────────
// "真多声部还是临时 divisi"谱面本来就不标、也不用猜——团员只关心"我唱上面
// 那条线还是下面那条线"。拆成 X·上 / X·下 两个虚拟声部后，声部选择/判定/
// 引导音/混音台/偏向分析全走现有按声部过滤链，下游零改动。
// 上下归属按音高排序（同拍高音=上声部，合唱排版铁律），不信 OMR 的 voice 号。

/** 双音拍占比达到该值才认定"并行双线"（偶发和音不拆） */
const SPLIT_MIN_DOUBLE_RATIO = 0.3;
/** 三音以上拍占比超过该值视为钢琴式和弦声部，不拆/不折叠 */
const SPLIT_MAX_TRIPLE_RATIO = 0.1;

/** 按起拍分组（同拍即"同时唱响"；1/1024 拍粒度容住浮点误差）。 */
function groupByBeat(notes: NoteModel[]): NoteModel[][] {
  const byBeat = new Map<number, NoteModel[]>();
  for (const n of notes) {
    const key = Math.round(n.beat_start * 1024);
    const group = byBeat.get(key);
    if (group) group.push(n);
    else byBeat.set(key, [n]);
  }
  return [...byBeat.values()];
}

/** 和弦密集（三音以上拍多）= 伴奏声部：折叠与拆分都不碰它。 */
function isAccompaniment(notes: NoteModel[]): boolean {
  const groups = groupByBeat(notes);
  if (groups.length === 0) return false;
  return groups.filter((g) => g.length >= 3).length / groups.length > SPLIT_MAX_TRIPLE_RATIO;
}

/**
 * 逻辑声部折叠：divisi 段落会让 Audiveris 把 2 个声部认成 3-4 个
 * （分支段多出的谱表被开成新逻辑声部）。按用户给的预期声部数 N，把
 * 人声声部依上下顺序折进 N 个桶（K=4,N=2 → (1,2)(3,4)，对应 S,S2/A,A2
 * 或 S,A/T,B 的排版惯例）；折出的双音形态交给 splitDoubledParts 拆
 * ·上/·下，归属按音高重排——比引擎的声部归并稳。伴奏声部豁免。
 */
export function foldParts(model: ScoreModel, vocalParts: number): ScoreModel {
  const notesOf = new Map(model.parts.map((p) => [p, model.notes.filter((n) => n.part === p)]));
  const voiceLike = model.parts.filter((p) => !isAccompaniment(notesOf.get(p) ?? []));
  if (vocalParts < 1 || voiceLike.length <= vocalParts) return model;

  // 连续均分，靠前的桶多拿余数：K=3,N=2 → 2+1
  const base = Math.floor(voiceLike.length / vocalParts);
  const extra = voiceLike.length % vocalParts;
  const rename = new Map<string, string>(); // 物理声部 → 逻辑声部名（桶首名）
  let cursor = 0;
  for (let b = 0; b < vocalParts; b++) {
    const size = base + (b < extra ? 1 : 0);
    const bucket = voiceLike.slice(cursor, cursor + size);
    cursor += size;
    for (const p of bucket) rename.set(p, bucket[0]);
  }

  const parts = model.parts
    .filter((p) => !rename.has(p) || rename.get(p) === p); // 桶首留位，其余成员并入
  const notes = model.notes
    .map((n) => (rename.has(n.part) ? { ...n, part: rename.get(n.part) as string } : n))
    .sort((a, b) => a.beat_start - b.beat_start || a.part.localeCompare(b.part));
  return { ...model, parts, notes };
}

/** 拆分后（或原样）的声部名后缀还原：淡化谱面时要映射回真实 instrument。 */
export function basePartName(part: string): string {
  return part.replace(/·[上下]$/, '');
}

export function splitDoubledParts(model: ScoreModel): ScoreModel {
  const parts: string[] = [];
  const notes: NoteModel[] = [];
  let anySplit = false;

  for (const part of model.parts) {
    const partNotes = model.notes.filter((n) => n.part === part);
    const groups = groupByBeat(partNotes);
    const doubles = groups.filter((g) => g.length >= 2).length;

    // 双 voice 记谱的判定素材（拆分触发与归属都用）
    const byVoice = new Map<string, NoteModel[]>();
    for (const n of partNotes) {
      const v = n.voice ?? '';
      const list = byVoice.get(v);
      if (list) list.push(n);
      else byVoice.set(v, [n]);
    }
    const voiceIds = [...byVoice.keys()];
    /**
     * 显式记谱的第二 voice 就是分支（不是推断出来的），门槛只需排掉
     * 单点噪声：≥4 个音且跨 ≥2 小节。合唱谱里"某几处分两条线"极常见，
     * 每一行都可能要分——按 8 个音的旧门槛会漏掉大半。
     */
    const substantial = (v: string): boolean => {
      const list = byVoice.get(v) as NoteModel[];
      return list.length >= 4 && new Set(list.map((n) => n.measure)).size >= 2;
    };
    const voiceSplittable = voiceIds.length === 2 && voiceIds.every(substantial);
    const splittable = !isAccompaniment(partNotes)
      && partNotes.length > 8
      && groups.length > 0
      && (voiceSplittable || doubles / groups.length >= SPLIT_MIN_DOUBLE_RATIO);

    if (!splittable) {
      parts.push(part);
      notes.push(...partNotes);
      continue;
    }

    anySplit = true;
    const upper = `${part}·上`;
    const lower = `${part}·下`;
    parts.push(upper, lower);

    // 双 voice 记谱优先按 voice 拆：休止在谱上是明确写着的，下声部
    // 不唱的段落就该真的没有音——按音高排序那套会把单音拍当"齐唱"
    // 复制到两边，给休止中的下声部制造成片假判定
    if (voiceSplittable) {
      const avg = (v: string): number => {
        const list = byVoice.get(v) as NoteModel[];
        return list.reduce((s, n) => s + n.midi, 0) / list.length;
      };
      const [hiVoice, loVoice] = avg(voiceIds[0]) >= avg(voiceIds[1])
        ? voiceIds
        : [voiceIds[1], voiceIds[0]];
      const hiNotes = byVoice.get(hiVoice) as NoteModel[];
      const loNotes = byVoice.get(loVoice) as NoteModel[];
      for (const n of hiNotes) notes.push({ ...n, part: upper });
      for (const n of loNotes) notes.push({ ...n, part: lower });

      // 分支线只在若干处出现时，其余段落唱主线（合唱惯例：Alto2 只在
      // 分开处唱下音，其他地方跟 Alto1 齐唱）——不补齐会让整条下线
      // 只剩几个音、其余段落无参考音可判。
      // ponytail: 覆盖率 <60% 判为"分支线"；≥60% 视为独立第二声部
      // （自带休止，不能补），阈值遇到反例再调
      const loBeats = new Set(loNotes.map((n) => Math.round(n.beat_start * 1024)));
      if (loBeats.size / groups.length < 0.6) {
        for (const n of hiNotes) {
          if (!loBeats.has(Math.round(n.beat_start * 1024))) notes.push({ ...n, part: lower });
        }
      }
      continue;
    }

    // 单 voice 和弦记谱：按音高归属，单音拍 = 齐唱（闭式记谱惯例），
    // 两条线都要唱——不复制会给下声部制造假"漏进"
    for (const g of groups) {
      const sorted = [...g].sort((a, b) => b.midi - a.midi);
      if (sorted.length === 1) {
        notes.push({ ...sorted[0], part: upper }, { ...sorted[0], part: lower });
      } else {
        notes.push({ ...sorted[0], part: upper });
        for (const n of sorted.slice(1)) notes.push({ ...n, part: lower });
      }
    }
  }

  if (!anySplit) return model;
  notes.sort((a, b) => a.beat_start - b.beat_start || a.part.localeCompare(b.part));
  return { ...model, parts, notes };
}
