// Vendored from sing-attune (https://github.com/leonarduk/sing-attune), Apache-2.0.
// Modifications: import paths flattened; see NOTICE.
import { describe, expect, it } from 'vitest';
import {
  AMBER_CENTS_THRESHOLD,
  GREEN_CENTS_THRESHOLD,
  centsOffPitch,
  classifyByCents,
  classifyPitchColor,
  expectedNoteAtBeat,
  expectedNotesAtBeat,
  isWithinTolerance,
  nearestExpectedNote,
} from './accuracy';
import type { NoteModel } from './score-model';

const notes: NoteModel[] = [
  { midi: 60, beat_start: 0, duration: 1, measure: 1, part: 'S', lyric: null },
  { midi: 62, beat_start: 1, duration: 2, measure: 1, part: 'S', lyric: null },
  { midi: 64, beat_start: 3, duration: 1, measure: 2, part: 'S', lyric: null },
];

describe('expectedNoteAtBeat', () => {
  it('returns null before first note', () => {
    expect(expectedNoteAtBeat(-0.1, notes)).toBeNull();
  });

  it('finds active note at exact start and interior beats', () => {
    expect(expectedNoteAtBeat(0, notes)?.midi).toBe(60);
    expect(expectedNoteAtBeat(1.5, notes)?.midi).toBe(62);
  });

  it('returns null in a gap or at note end boundary', () => {
    expect(expectedNoteAtBeat(4, notes)).toBeNull();
    expect(expectedNoteAtBeat(3, notes)?.midi).toBe(64);
  });
});

describe('divisi 分支拍的多候选与就近匹配', () => {
  // 同拍双音（临时分支）：60 与 64 同时在响；长音 55 从更早起、盖住第 1 拍
  const divisi: NoteModel[] = [
    { midi: 55, beat_start: 0, duration: 2, measure: 1, part: 'S', lyric: null },
    { midi: 60, beat_start: 1, duration: 1, measure: 1, part: 'S', lyric: null },
    { midi: 64, beat_start: 1, duration: 1, measure: 1, part: 'S', lyric: null },
  ];

  it('expectedNotesAtBeat 收齐同拍与跨拍重叠的所有在响音', () => {
    expect(expectedNotesAtBeat(1.5, divisi).map((n) => n.midi).sort()).toEqual([55, 60, 64]);
    expect(expectedNotesAtBeat(0.5, divisi).map((n) => n.midi)).toEqual([55]);
  });

  it('nearestExpectedNote 按唱到的音就近取：唱哪条线都算对', () => {
    expect(nearestExpectedNote(1.5, divisi, 63.8)?.midi).toBe(64);
    expect(nearestExpectedNote(1.5, divisi, 60.4)?.midi).toBe(60);
  });

  it('八度归一时用八度不敏感距离（低八度唱上线不该被判成下线）', () => {
    expect(nearestExpectedNote(1.5, divisi, 64 - 12, true)?.midi).toBe(64);
    expect(nearestExpectedNote(1.5, divisi, 64 - 12, false)?.midi).toBe(55);
  });
});

describe('classifyPitchColor', () => {
  it('returns grey for low confidence (conf < 0.6)', () => {
    expect(classifyPitchColor(60, 60, 0.59)).toBe('grey');
  });

  // Rest suppression is enforced by PitchOverlay.pushFrame() which checks
  // expectedNoteAtBeat() and returns early when null — classifyPitchColor
  // is never called during rests and no longer accepts null as expectedMidi.


  it('accepts a custom confidence threshold', () => {
    expect(classifyPitchColor(60, 60, 0.74, 0.75)).toBe('grey');
    expect(classifyPitchColor(60, 60, 0.75, 0.75)).toBe('green');
  });

  it('applies cents thresholds for green/amber/red', () => {
    expect(classifyPitchColor(60.49, 60, 0.8)).toBe('green');
    expect(classifyPitchColor(60.75, 60, 0.8)).toBe('amber');
    expect(classifyPitchColor(61.2, 60, 0.8)).toBe('red');
  });

  it('classifies a note exactly on the green boundary (50 cents inclusive)', () => {
    // 0.50 semitones = exactly 50 cents — boundary is inclusive for green
    expect(classifyPitchColor(60.50, 60, 0.8)).toBe('green');
  });

  it('classifies a note just inside amber (51 cents)', () => {
    // 0.51 semitones = 51 cents — just above green threshold
    expect(classifyPitchColor(60.51, 60, 0.8)).toBe('amber');
  });
});

describe('shared cents helpers', () => {
  it('computes signed cents from midi deltas', () => {
    expect(centsOffPitch(60.2, 60)).toBeCloseTo(20, 5);
    expect(centsOffPitch(59.8, 60)).toBeCloseTo(-20, 5);
  });

  it('classifies tolerance bands using shared constants', () => {
    expect(classifyByCents(GREEN_CENTS_THRESHOLD)).toBe('green');
    expect(classifyByCents(GREEN_CENTS_THRESHOLD + 1)).toBe('amber');
    expect(classifyByCents(AMBER_CENTS_THRESHOLD + 1)).toBe('red');
  });

  it('reports in-tolerance based on green threshold only', () => {
    expect(isWithinTolerance(49)).toBe(true);
    expect(isWithinTolerance(50)).toBe(true);
    expect(isWithinTolerance(51)).toBe(false);
  });
});
