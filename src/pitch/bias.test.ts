import { describe, expect, it } from 'vitest';
import { analyzeBias, biasPerNote } from './bias';
import type { NoteModel } from '../vendor/sing-attune/score-model';
import type { SessionFrame } from '../vendor/sing-attune/session-recording';

function note(part: string, beat_start: number, midi: number): NoteModel {
  return { part, beat_start, duration: 1, midi, measure: Math.floor(beat_start / 4) + 1, lyric: null };
}

// Alto 唱 65(F4)，Soprano 在上方 69(A4)——相距 4 半音，够得着"带跑"
const ALTO = [note('Alto', 0, 65), note('Alto', 1, 65), note('Alto', 2, 65), note('Alto', 3, 65)];
const SOPRANO = [note('Soprano', 0, 69), note('Soprano', 1, 69), note('Soprano', 2, 69), note('Soprano', 3, 69)];
const ALL = [...ALTO, ...SOPRANO];

/** 每个音符生成 5 帧，唱 sungMidi */
function take(sungPerNote: number[]): SessionFrame[] {
  const frames: SessionFrame[] = [];
  sungPerNote.forEach((sung, i) => {
    for (let k = 0; k < 5; k++) {
      const beat = i + k * 0.19;
      frames.push({ t: beat * 500, beat, midi: sung, conf: 0.9, expected_midi: 65, measure: 1 });
    }
  });
  return frames;
}

describe('biasPerNote', () => {
  it('correct notes are not biased', () => {
    expect(biasPerNote(take([65, 65.2, 64.9, 65]), ALTO, ALL, 'Alto')).toEqual([null, null, null, null]);
  });

  it('wrong note near soprano reference is biased to Soprano', () => {
    // 第 2、3 个音唱到 69.1（离 Soprano 69 只差 10 音分）
    expect(biasPerNote(take([65, 69.1, 69.1, 65]), ALTO, ALL, 'Alto')).toEqual([null, 'Soprano', 'Soprano', null]);
  });

  it('wrong note far from every part is an error but not biased', () => {
    // 67 离 Alto 200 音分、离 Soprano 200 音分——错但没被谁带
    expect(biasPerNote(take([65, 67, 65, 65]), ALTO, ALL, 'Alto')).toEqual([null, null, null, null]);
  });
});

describe('analyzeBias', () => {
  it('needs at least 2 consecutive biased notes', () => {
    expect(analyzeBias(take([65, 69.1, 65, 65]), ALTO, ALL, 'Alto')).toEqual([]);
  });

  it('reports span with measure range', () => {
    const spans = analyzeBias(take([65, 69.1, 69.05, 65]), ALTO, ALL, 'Alto');
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({ part: 'Soprano', fromMeasure: 1, toMeasure: 1, noteCount: 2 });
  });
});
