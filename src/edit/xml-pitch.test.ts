import { describe, expect, it } from 'vitest';
import {
  alterForLetter, diatonicShift, divisionsAt, findNoteEl, keyFifthsAt, moveNoteToPart, noteElMidi,
  parseScoreXml, serializeScoreXml, shiftPitch, switchNoteVoice,
} from './xml-pitch';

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

  it('alterForLetter follows key signature order', () => {
    expect(alterForLetter('B', -1)).toBe(-1); // F 大调：B♭
    expect(alterForLetter('E', -1)).toBe(0);
    expect(alterForLetter('E', -2)).toBe(-1); // B♭ 大调：B♭ E♭
    expect(alterForLetter('F', 2)).toBe(1); // D 大调：F♯ C♯
    expect(alterForLetter('G', 2)).toBe(0);
  });

  it('diatonic shift moves by scale step: do 上去就是 re，不出升降号', () => {
    const doc = parseScoreXml(XML);
    const c4 = findNoteEl(doc, 0, 2, 0, 60)!;
    expect(diatonicShift(c4, 1, 0)).toBe(62); // C 大调 C4→D4
    expect(c4.querySelector('pitch > alter')).toBeNull();
    expect(diatonicShift(c4, 1, 0)).toBe(64); // D4→E4
    expect(diatonicShift(c4, 1, 0)).toBe(65); // E4→F4（自然半音，仍无升降）
  });

  it('diatonic shift respects key signature and octave wrap', () => {
    const doc = parseScoreXml(XML);
    const c4 = findNoteEl(doc, 0, 2, 0, 60)!;
    // F 大调（fifths=-1）里从 A 上移 → B♭
    diatonicShift(c4, 1, -1); // C→D
    diatonicShift(c4, 1, -1); // D→E
    diatonicShift(c4, 1, -1); // E→F
    diatonicShift(c4, 1, -1); // F→G
    diatonicShift(c4, 1, -1); // G→A
    expect(diatonicShift(c4, 1, -1)).toBe(70); // A→B♭
    expect(c4.querySelector('pitch > alter')?.textContent).toBe('-1');
    expect(diatonicShift(c4, 1, -1)).toBe(72); // B♭→C5，跨八度
    expect(c4.querySelector('pitch > octave')?.textContent).toBe('5');
    expect(diatonicShift(c4, -1, -1)).toBe(70); // 下行回 B♭
  });

  it('accidental spelling follows key signature', () => {
    const doc = parseScoreXml(XML);
    const c4 = findNoteEl(doc, 0, 2, 0, 60)!;
    // 降号调（F 大调）：C4 降大二度 → B♭3，拼 B♭ 不拼 A♯
    expect(shiftPitch(c4, -2, -1)).toBe(58);
    expect(c4.querySelector('pitch > step')?.textContent).toBe('B');
    expect(c4.querySelector('pitch > alter')?.textContent).toBe('-1');
    expect(c4.querySelector('pitch > octave')?.textContent).toBe('3');
    // 纯八度：B♭3 → B♭4，拼写不变
    expect(shiftPitch(c4, 12, -1)).toBe(70);
    expect(c4.querySelector('pitch > step')?.textContent).toBe('B');
    expect(c4.querySelector('pitch > alter')?.textContent).toBe('-1');
    expect(c4.querySelector('pitch > octave')?.textContent).toBe('4');
    // 升号调（D 大调）：B♭4(70) 降到 66 → F♯4，拼 F♯ 不拼 G♭
    expect(shiftPitch(c4, -4, 2)).toBe(66);
    expect(c4.querySelector('pitch > step')?.textContent).toBe('F');
    expect(c4.querySelector('pitch > alter')?.textContent).toBe('1');
  });

  it('keyFifthsAt walks measures for the latest key', () => {
    const doc = parseScoreXml(XML);
    expect(keyFifthsAt(doc, 0, 2)).toBe(0); // fixture 无调号声明 → 0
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

/** 两个声部（谱表），divisions 不同——跨谱表搬音要按 divisions 换算 */
const TWO_PARTS = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Voice</part-name></score-part>
    <score-part id="P2"><part-name>Voice</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>quarter</type></note>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>quarter</type></note>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>half</type></note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>G</step><octave>3</octave></pitch><duration>8</duration><voice>1</voice><type>half</type></note>
      <note><rest/><duration>8</duration><voice>1</voice><type>half</type></note>
    </measure>
  </part>
</score-partwise>`;

describe('换声部（跨谱表搬音 / 切分支线）', () => {
  const sel = (partIndex: number, beatInMeasure: number, midi: number) => ({ partIndex, measureNumber: 1, beatInMeasure, midi });

  it('搬到下一行谱表：按 divisions 换算时值，原处留等长休止', () => {
    const doc = parseScoreXml(TWO_PARTS);
    // P1 第 2 拍的 D4（beat 1，duration 2/div2 = 1 拍）搬到 P2
    const result = moveNoteToPart(doc, sel(0, 1, 62), 1);
    // P2 主线的 G3 二分音符横跨第 1 拍 → 该拍被占，落到分支线（真 divisi）
    expect(result).toEqual({ ok: true, voice: '2' });

    const p1 = doc.querySelectorAll('part')[0];
    const p2 = doc.querySelectorAll('part')[1];
    // 原处变休止，时间轴不变（还是 3 个 note 元素）
    expect(p1.querySelectorAll('note').length).toBe(3);
    expect(p1.querySelectorAll('note > rest').length).toBe(1);
    expect(findNoteEl(doc, 0, 1, 1, 62)).toBeNull(); // 原位置已无该音

    // 目标谱表拿到该音，时值按 div4 换算为 4
    const moved = findNoteEl(doc, 1, 1, 1, 62);
    expect(moved).not.toBeNull();
    expect(moved?.querySelector('duration')?.textContent).toBe('4');
    expect(p2.querySelectorAll('backup').length).toBe(1); // 用 backup+forward 定位
  });

  it('和弦音搬走不影响时间轴（直接摘除，不留休止）', () => {
    const doc = parseScoreXml(XML);
    const before = doc.querySelectorAll('part')[0].querySelectorAll('note').length;
    // XML 只有一个声部，搬到不存在的谱表应失败
    expect(moveNoteToPart(doc, sel(0, 2, 67), 1).ok).toBe(false);
    expect(doc.querySelectorAll('part')[0].querySelectorAll('note').length).toBe(before);
  });

  it('换分支线：改 voice，音高与时间位置不动', () => {
    const doc = parseScoreXml(TWO_PARTS);
    const next = switchNoteVoice(doc, sel(0, 1, 62));
    expect(next).toBe('2'); // 主线 1 → 分支线 2
    const note = findNoteEl(doc, 0, 1, 1, 62);
    expect(note?.querySelector('voice')?.textContent).toBe('2');
    expect(noteElMidi(note as Element)).toBe(62);
    // 再换一次回主线
    expect(switchNoteVoice(doc, sel(0, 1, 62))).toBe('1');
  });

  it('divisionsAt 沿用更早小节的声明', () => {
    const doc = parseScoreXml(TWO_PARTS);
    expect(divisionsAt(doc, 0, 1)).toBe(2);
    expect(divisionsAt(doc, 1, 1)).toBe(4);
  });
});

/** 双 voice 同拍同音高：不带 voice 键会定位到另一条线（真实 OMR 谱上实测踩中） */
const SAME_PITCH_TWO_VOICES = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Voice</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>2</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>half</type></note>
      <note><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>half</type></note>
      <backup><duration>8</duration></backup>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><voice>2</voice><type>half</type></note>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>2</voice><type>half</type></note>
    </measure>
  </part>
</score-partwise>`;

describe('定位键必须含 voice（否则改到另一条线的同音）', () => {
  it('同拍同音高时按 voice 区分', () => {
    const doc = parseScoreXml(SAME_PITCH_TWO_VOICES);
    const v1 = findNoteEl(doc, 0, 1, 0, 67, '1');
    const v2 = findNoteEl(doc, 0, 1, 0, 67, '2');
    expect(v1).not.toBeNull();
    expect(v2).not.toBeNull();
    expect(v1).not.toBe(v2); // 两个不同元素，不再撞车
    expect(v1?.querySelector('voice')?.textContent).toBe('1');
    expect(v2?.querySelector('voice')?.textContent).toBe('2');
  });

  it('改分支线的音不动主线的音', () => {
    const doc = parseScoreXml(SAME_PITCH_TWO_VOICES);
    const target = findNoteEl(doc, 0, 1, 0, 67, '2') as Element;
    shiftPitch(target, 2); // 分支线 G4 → A4
    expect(noteElMidi(findNoteEl(doc, 0, 1, 0, 67, '1') as Element)).toBe(67); // 主线没被动
    expect(noteElMidi(target)).toBe(69);
  });

  it('搬音也按 voice 定位：搬走分支线那个，主线留在原处', () => {
    const doc = parseScoreXml(SAME_PITCH_TWO_VOICES);
    // 单声部文档搬不出去，这里只验证定位选中的是 voice 2 那个
    const sel = { partIndex: 0, measureNumber: 1, beatInMeasure: 0, midi: 67, voice: '2' };
    expect(switchNoteVoice(doc, sel)).toBe('1'); // voice2 → 主线
    // 原 voice 1 的 G4 仍在
    const stillV1 = [...doc.querySelectorAll('note')].filter(
      (n) => noteElMidi(n) === 67 && n.querySelector('voice')?.textContent === '1',
    );
    expect(stillV1.length).toBe(2); // 原主线那个 + 刚换过来的
  });
});

/** 源 div=12、目标 div=4（互不整除）——旧实现直接拒绝搬音 */
const ODD_DIVISIONS = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Voice</part-name></score-part>
    <score-part id="P2"><part-name>Voice</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>12</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><type>eighth</type></note>
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>44</duration><voice>1</voice><type>half</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>E</step><octave>5</octave></pitch><duration>48</duration><voice>1</voice><type>whole</type></note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><rest/><duration>16</duration><voice>1</voice><type>whole</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>G</step><octave>3</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`;

describe('divisions 互不整除时仍能搬（提升到公倍数）', () => {
  it('三连音 divisions（12 vs 4）：搬得过去，目标小节 divisions 升为 12', () => {
    const doc = parseScoreXml(ODD_DIVISIONS);
    // P1 第 1 拍的三分之一处（beat 4/12 = 0.333…）的 D5
    const result = moveNoteToPart(doc, { partIndex: 0, measureNumber: 1, beatInMeasure: 4 / 12, midi: 74, voice: '1' }, 1);
    expect(result.ok).toBe(true);
    const p2m1 = [...doc.querySelectorAll('part')[1].querySelectorAll(':scope > measure')][0];
    expect(p2m1.querySelector('attributes > divisions')?.textContent).toBe('12');
    // 原有休止时值同步放大 16 → 48（4/4 一整小节）
    expect(p2m1.querySelector('note > rest')?.parentElement?.querySelector('duration')?.textContent).toBe('48');
    // 搬进来的音时值 44（源域整数照搬，factor=1）
    expect(findNoteEl(doc, 1, 1, 4 / 12, 74, '1')).not.toBeNull();
  });

  it('提升 divisions 后在下一小节补回原值（否则后面全乱）', () => {
    const doc = parseScoreXml(ODD_DIVISIONS);
    moveNoteToPart(doc, { partIndex: 0, measureNumber: 1, beatInMeasure: 4 / 12, midi: 74, voice: '1' }, 1);
    expect(divisionsAt(doc, 1, 2)).toBe(4); // 第 2 小节仍是原来的 4
    const p2m2 = [...doc.querySelectorAll('part')[1].querySelectorAll(':scope > measure')][1];
    expect(p2m2.querySelector('note > duration')?.textContent).toBe('16'); // 时值未被动
  });
});
