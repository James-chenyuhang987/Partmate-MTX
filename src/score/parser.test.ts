import { describe, expect, it } from 'vitest';
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import type { NoteModel, ScoreModel } from '../vendor/sing-attune/score-model';
import { basePartName, extractScoreModel, splitDoubledParts } from './parser';

/** 造一条正常的 VoiceEntry（beat = whole note 时间戳 ×4）。 */
function entry(absWhole: number, midiHalfTone: number, measureNumber: number) {
  return {
    ParentSourceStaffEntry: {
      VerticalContainerParent: {
        getAbsoluteTimestamp: () => ({ RealValue: absWhole }),
        ParentMeasure: { MeasureNumber: measureNumber, AbsoluteTimestamp: { RealValue: absWhole } },
      },
    },
    Timestamp: { RealValue: 0 },
    Notes: [{
      Pitch: {},
      isRest: () => false,
      halfTone: midiHalfTone,
      Length: { RealValue: 0.25 },
    }],
  };
}

/** OMR 畸形条目：OSMD 的 Fraction 运算在内部抛错（reading 'denominator'）。 */
function poisonedEntry() {
  const e = entry(0.25, 50, 1);
  e.ParentSourceStaffEntry.VerticalContainerParent.getAbsoluteTimestamp = () => {
    throw new TypeError("Cannot read properties of undefined (reading 'denominator')");
  };
  // 兜底路径也一并打断（真实畸形条目往往两条路都是坏的）
  (e as { Timestamp: unknown }).Timestamp = undefined;
  (e.ParentSourceStaffEntry.VerticalContainerParent as { ParentMeasure: unknown }).ParentMeasure = {
    MeasureNumber: 1,
    get AbsoluteTimestamp(): never {
      throw new TypeError("Cannot read properties of undefined (reading 'denominator')");
    },
  };
  return e;
}

function fakeOsmd(entries: unknown[]): OpenSheetMusicDisplay {
  return {
    Sheet: {
      TitleString: '测试',
      DefaultStartTempoInBpm: 120,
      SourceMeasures: [],
      Instruments: [{ Name: 'Voice', Voices: [{ VoiceEntries: entries }] }],
    },
  } as unknown as OpenSheetMusicDisplay;
}

describe('extractScoreModel', () => {
  it('单个畸形条目被跳过，不毁掉整个模型（谱面已渲染而模型抛错=声部全消失）', () => {
    const model = extractScoreModel(fakeOsmd([
      entry(0, 48, 1),
      poisonedEntry(),
      entry(0.5, 52, 1),
    ]));
    expect(model.parts).toEqual(['Voice']);
    expect(model.notes.map((n) => n.beat_start)).toEqual([0, 2]); // 坏的那条没了，好的都在
    expect(model.notes.map((n) => n.midi)).toEqual([60, 64]);
  });

  it('正常条目全部保留', () => {
    const model = extractScoreModel(fakeOsmd([entry(0, 48, 1), entry(0.25, 50, 1)]));
    expect(model.notes).toHaveLength(2);
    expect(model.total_beats).toBe(2);
  });
});

// ── 同行双音拆分 ──────────────────────────────────────────────────────────────
function note(part: string, beat: number, midi: number, lyric: string | null = null): NoteModel {
  return { part, beat_start: beat, duration: 1, midi, measure: Math.floor(beat / 4) + 1, lyric };
}

function modelOf(parts: string[], notes: NoteModel[]): ScoreModel {
  return {
    title: '', parts, notes, tempo_marks: [{ beat: 0, bpm: 100 }],
    time_signatures: [], total_beats: 16,
  };
}

describe('splitDoubledParts', () => {
  it('闭式双音声部拆成 ·上/·下，高音归上；单音拍齐唱进两边', () => {
    const notes: NoteModel[] = [];
    for (let b = 0; b < 10; b++) {
      notes.push(note('Voice', b, 67, '词'));      // 上：G4
      if (b !== 3) notes.push(note('Voice', b, 60)); // 下：C4（第 3 拍单音=齐唱）
    }
    const out = splitDoubledParts(modelOf(['Voice'], notes));
    expect(out.parts).toEqual(['Voice·上', 'Voice·下']);
    const upper = out.notes.filter((n) => n.part === 'Voice·上');
    const lower = out.notes.filter((n) => n.part === 'Voice·下');
    expect(upper.every((n) => n.midi === 67)).toBe(true);
    expect(upper).toHaveLength(10);
    expect(lower).toHaveLength(10); // 齐唱拍复制进下声部
    expect(lower.find((n) => n.beat_start === 3)?.midi).toBe(67);
    expect(upper[0].lyric).toBe('词'); // 歌词跟着上声部走
  });

  it('单线声部与钢琴式和弦声部不拆', () => {
    const single = Array.from({ length: 12 }, (_, b) => note('Solo', b, 62));
    const piano: NoteModel[] = [];
    for (let b = 0; b < 12; b++) for (const m of [48, 52, 55]) piano.push(note('Piano', b, m)); // 三和弦
    const out = splitDoubledParts(modelOf(['Solo', 'Piano'], [...single, ...piano]));
    expect(out.parts).toEqual(['Solo', 'Piano']);
    expect(out.notes).toHaveLength(single.length + piano.length);
  });

  it('偶发和音（双音拍占比低）不拆', () => {
    const notes = Array.from({ length: 20 }, (_, b) => note('Voice', b, 65));
    notes.push(note('Voice', 5, 60), note('Voice', 11, 60)); // 只有 2/20 拍是双音
    const out = splitDoubledParts(modelOf(['Voice'], notes));
    expect(out.parts).toEqual(['Voice']);
  });
});

describe('basePartName', () => {
  it('剥掉虚拟后缀；真实名原样', () => {
    expect(basePartName('Voice·上')).toBe('Voice');
    expect(basePartName('Soprano·下')).toBe('Soprano');
    expect(basePartName('Piano')).toBe('Piano');
  });
});
