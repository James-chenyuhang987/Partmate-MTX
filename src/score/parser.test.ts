import { describe, expect, it } from 'vitest';
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { extractScoreModel } from './parser';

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
