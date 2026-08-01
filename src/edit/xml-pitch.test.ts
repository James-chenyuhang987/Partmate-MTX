import { describe, expect, it } from 'vitest';
import { findNoteEl, noteElMidi, parseScoreXml, serializeScoreXml, shiftPitch } from './xml-pitch';

/** 一个声部两小节：m1 有双 voice（backup）+ chord；m2 两个同音 C4 在不同拍 */
const XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>S</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration></note>
      <note><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration></note>
      <backup><duration>8</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>8</duration></note>
    </measure>
    <measure number="2">
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration></note>
      <note><pitch><step>D</step><alter>1</alter><octave>4</octave></pitch><duration>2</duration></note>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note>
    </measure>
  </part>
</score-partwise>`;

describe('xml-pitch', () => {
  it('noteElMidi handles alter', () => {
    const doc = parseScoreXml(XML);
    const notes = doc.querySelectorAll('measure[number="2"] > note');
    expect(noteElMidi(notes[1])).toBe(63); // D#4
  });

  it('finds note across voices and chords by beat+midi', () => {
    const doc = parseScoreXml(XML);
    // m1: voice2 的 C3（beat 0，整小节）
    expect(noteElMidi(findNoteEl(doc, 0, 1, 0, 48)!)).toBe(48);
    // m1: chord 音 G4 与 E4 同拍（beat 2）
    expect(noteElMidi(findNoteEl(doc, 0, 1, 2, 67)!)).toBe(67);
    // m2: 两个 C4——beat 2 的那个（第三音），不是 beat 0 的
    const c4late = findNoteEl(doc, 0, 2, 2, 60)!;
    expect([...c4late.parentElement!.children].indexOf(c4late)).toBe(2);
  });

  it('returns null when off by more than a beat', () => {
    const doc = parseScoreXml(XML);
    expect(findNoteEl(doc, 0, 2, 3.5, 63)).toBeNull(); // D#4 在 beat 1，差 2.5 拍
  });

  it('shiftPitch rewrites step/alter/octave and survives round-trip', () => {
    const doc = parseScoreXml(XML);
    const note = findNoteEl(doc, 0, 2, 0, 60)!; // C4
    expect(shiftPitch(note, 1)).toBe(61); // C#4
    const xml2 = serializeScoreXml(doc);
    const doc2 = parseScoreXml(xml2);
    const again = findNoteEl(doc2, 0, 2, 0, 61)!;
    expect(noteElMidi(again)).toBe(61);
    expect(again.querySelector('pitch > alter')?.textContent).toBe('1');
    // 降回去 alter 应消失
    expect(shiftPitch(again, -1)).toBe(60);
    expect(again.querySelector('pitch > alter')).toBeNull();
    // 八度
    expect(shiftPitch(again, 12)).toBe(72);
    expect(again.querySelector('pitch > octave')?.textContent).toBe('5');
  });
});
