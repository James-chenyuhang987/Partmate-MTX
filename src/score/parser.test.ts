import { describe, expect, it } from 'vitest';
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import type { NoteModel, ScoreModel } from '../vendor/sing-attune/score-model';
import { applyPartHints, basePartName, extractScoreModel, foldParts, splitDoubledParts } from './parser';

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

describe('splitDoubledParts · 双 voice 记谱', () => {
  it('分支线只在几处出现：其余段落按齐唱补主线（Alto2 惯例）', () => {
    const notes: NoteModel[] = [];
    for (let b = 0; b < 24; b++) notes.push({ ...note('Voice', b, 60), voice: '1' });
    for (let b = 0; b < 8; b++) notes.push({ ...note('Voice', b, 55), voice: '2' }); // 分支只占 1/3
    const out = splitDoubledParts(modelOf(['Voice'], notes));
    expect(out.parts).toEqual(['Voice·上', 'Voice·下']);
    const upper = out.notes.filter((n) => n.part === 'Voice·上');
    const lower = out.notes.filter((n) => n.part === 'Voice·下');
    expect(upper).toHaveLength(24);
    expect(lower).toHaveLength(24); // 8 个分支音 + 16 个齐唱补齐
    expect(lower.filter((n) => n.midi === 55)).toHaveLength(8);
    expect(lower.filter((n) => n.midi === 60)).toHaveLength(16);
  });

  it('第二 voice 覆盖大半（独立第二声部，自带休止）不补齐', () => {
    const notes: NoteModel[] = [];
    for (let b = 0; b < 20; b++) notes.push({ ...note('Voice', b, 60), voice: '1' });
    for (let b = 0; b < 18; b++) notes.push({ ...note('Voice', b, 52), voice: '5' }); // 覆盖 90%
    const out = splitDoubledParts(modelOf(['Voice'], notes));
    expect(out.notes.filter((n) => n.part === 'Voice·下')).toHaveLength(18);
  });

  it('只有几个音的分支也拆（每行都可能分声部），单点噪声不拆', () => {
    const few: NoteModel[] = [];
    for (let b = 0; b < 30; b++) few.push({ ...note('Voice', b, 65), voice: '1' });
    for (const b of [4, 5, 12, 13]) few.push({ ...note('Voice', b, 60), voice: '2' }); // 4 音跨 2 小节
    expect(splitDoubledParts(modelOf(['Voice'], few)).parts).toEqual(['Voice·上', 'Voice·下']);

    const noise: NoteModel[] = [];
    for (let b = 0; b < 30; b++) noise.push({ ...note('Voice', b, 65), voice: '1' });
    noise.push({ ...note('Voice', 3, 60), voice: '2' }, { ...note('Voice', 3.5, 60), voice: '2' });
    expect(splitDoubledParts(modelOf(['Voice'], noise)).parts).toEqual(['Voice']); // 同一小节 2 音 = 噪声
  });

  it('上下按平均音高归属，不信 voice 编号（OMR 符干噪声）', () => {
    const notes: NoteModel[] = [];
    // voice 编号反着来：voice 9 反而是高音线
    for (let b = 0; b < 12; b++) notes.push({ ...note('Voice', b, 67), voice: '9' });
    for (let b = 0; b < 12; b++) notes.push({ ...note('Voice', b, 58), voice: '1' });
    const out = splitDoubledParts(modelOf(['Voice'], notes));
    expect(out.notes.filter((n) => n.part === 'Voice·上').every((n) => n.midi === 67)).toBe(true);
  });

  it('不足 4 个音的第二 voice 不拆——判定端就近匹配兜底', () => {
    const notes: NoteModel[] = [];
    for (let b = 0; b < 30; b++) notes.push({ ...note('Voice', b, 65), voice: '1' });
    notes.push({ ...note('Voice', 10, 60), voice: '2' }, { ...note('Voice', 11, 60), voice: '2' });
    const out = splitDoubledParts(modelOf(['Voice'], notes));
    expect(out.parts).toEqual(['Voice']);
  });
});

describe('foldParts / applyPartHints', () => {
  /** 2 声部 + divisi：引擎认成 4 个人声声部 + 1 个钢琴 */
  function driftedModel(): ScoreModel {
    const notes: NoteModel[] = [];
    for (let b = 0; b < 12; b++) {
      notes.push(note('Voice', b, 72));    // S
      notes.push(note('Voice 2', b, 67));  // S2（divisi 分出来的）
      notes.push(note('Voice 3', b, 64));  // A
      notes.push(note('Voice 4', b, 60));  // A2
      for (const m of [48, 52, 55]) notes.push(note('Piano', b, m)); // 伴奏三和弦
    }
    return modelOf(['Voice', 'Voice 2', 'Voice 3', 'Voice 4', 'Piano'], notes);
  }

  it('K=4 折叠到 N=2：上下相邻并桶，伴奏豁免', () => {
    const out = foldParts(driftedModel(), 2);
    expect(out.parts).toEqual(['Voice', 'Voice 3', 'Piano']);
    const p1 = out.notes.filter((n) => n.part === 'Voice');
    expect([...new Set(p1.map((n) => n.midi))].sort()).toEqual([67, 72]); // S+S2 并成双音
    expect(out.notes.filter((n) => n.part === 'Piano')).toHaveLength(36); // 伴奏原样
  });

  it('K=3 折到 N=2：靠前的桶多拿（2+1）', () => {
    const m = driftedModel();
    const three = { ...m, parts: m.parts.slice(0, 3), notes: m.notes.filter((n) => n.part !== 'Voice 4' && n.part !== 'Piano') };
    const out = foldParts(three, 2);
    expect(out.parts).toEqual(['Voice', 'Voice 3']);
    expect([...new Set(out.notes.filter((n) => n.part === 'Voice 3').map((n) => n.midi))]).toEqual([64]);
  });

  it('声部数不超过预期 / 自动模式：不折叠', () => {
    const m = driftedModel();
    expect(foldParts(m, 5).parts).toEqual(m.parts);
    expect(applyPartHints(m, { vocalParts: null }).parts.length).toBeGreaterThan(0);
  });

  it('applyPartHints 全链：折叠出的双音再拆 ·上/·下，音高归属正确', () => {
    const out = applyPartHints(driftedModel(), { vocalParts: 2 });
    expect(out.parts).toEqual(['Voice·上', 'Voice·下', 'Voice 3·上', 'Voice 3·下', 'Piano']);
    const upper = out.notes.filter((n) => n.part === 'Voice·上');
    expect([...new Set(upper.map((n) => n.midi))]).toEqual([72]); // 上线全是 S
  });
});

describe('basePartName', () => {
  it('剥掉虚拟后缀；真实名原样', () => {
    expect(basePartName('Voice·上')).toBe('Voice');
    expect(basePartName('Soprano·下')).toBe('Soprano');
    expect(basePartName('Piano')).toBe('Piano');
  });
});
