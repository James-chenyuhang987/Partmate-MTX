/**
 * MusicXML 音高编辑（自研音高校正器的纯逻辑层）。
 *
 * 定位：按 (声部序号, 小节号, 小节内 beat 偏移, 当前 midi) 在 XML 里找到
 * 那个 <note>——通过完整走谱（divisions/backup/forward/chord）计算每个
 * 音符的 beat 偏移，midi 相同时取偏移最近的。
 * 修改：midi ± 半音/八度 → 回写 <pitch>（step/alter/octave，升号拼写），
 * 并删除 <accidental> 显示元素（让渲染器按新音高重推）。
 *
 * ponytail: 只改音高不改时值——时值编辑是节奏重排的无底洞，走 MuseScore。
 */

const STEP_SEMITONE: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** 升号拼写：半音 → [step, alter] */
const SPELL_SHARP: Array<[string, number]> = [
  ['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0],
  ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0],
];
/** 降号拼写 */
const SPELL_FLAT: Array<[string, number]> = [
  ['C', 0], ['D', -1], ['D', 0], ['E', -1], ['E', 0], ['F', 0],
  ['G', -1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0],
];

export function parseScoreXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('MusicXML 解析失败');
  return doc;
}

export function serializeScoreXml(doc: Document): string {
  return new XMLSerializer().serializeToString(doc);
}

export function noteElMidi(note: Element): number | null {
  const pitch = note.querySelector(':scope > pitch');
  if (!pitch) return null;
  const step = pitch.querySelector('step')?.textContent ?? '';
  const octave = Number(pitch.querySelector('octave')?.textContent);
  const alter = Number(pitch.querySelector('alter')?.textContent ?? 0);
  if (!(step in STEP_SEMITONE) || !Number.isFinite(octave)) return null;
  return 12 * (octave + 1) + STEP_SEMITONE[step] + alter;
}

/**
 * 找到目标音符元素。
 * @param partIndex     声部序号（score-part 顺序，与解析层 instruments 一致）
 * @param measureNumber 小节号（measure number 属性，字符串比较）
 * @param beatInMeasure 小节内 beat 偏移（四分音符单位）
 * @param midi          当前音高（八度归一前的真实 midi）
 */
export function findNoteEl(
  doc: Document,
  partIndex: number,
  measureNumber: string | number,
  beatInMeasure: number,
  midi: number,
  /**
   * voice 号。缺了它，双 voice 谱上"同拍同音高"的两个音无法区分——
   * 点分支线的音会改到主线那个（实测真实 OMR 谱 184 音里 3 处踩中）。
   */
  voice?: string,
): Element | null {
  const part = doc.querySelectorAll('part')[partIndex];
  if (!part) return null;
  const measure = [...part.querySelectorAll(':scope > measure')]
    .find((m) => m.getAttribute('number') === String(measureNumber));
  if (!measure) return null;

  let divisions = Number(measure.querySelector('attributes > divisions')?.textContent);
  if (!Number.isFinite(divisions) || divisions <= 0) {
    // divisions 声明在更早的小节：向前找最近的
    for (const m of [...part.querySelectorAll(':scope > measure')]) {
      const d = Number(m.querySelector('attributes > divisions')?.textContent);
      if (Number.isFinite(d) && d > 0) divisions = d;
      if (m === measure) break;
    }
  }
  if (!Number.isFinite(divisions) || divisions <= 0) divisions = 1;

  // 完整走谱算每个 note 的 beat 偏移
  let cursor = 0; // divisions 单位
  let best: { el: Element; dist: number } | null = null;
  for (const el of [...measure.children]) {
    const tag = el.tagName;
    if (tag === 'backup') {
      cursor -= Number(el.querySelector('duration')?.textContent ?? 0);
    } else if (tag === 'forward') {
      cursor += Number(el.querySelector('duration')?.textContent ?? 0);
    } else if (tag === 'note') {
      const isChord = el.querySelector(':scope > chord') !== null;
      const dur = Number(el.querySelector(':scope > duration')?.textContent ?? 0);
      const noteStart = isChord ? cursor - dur : cursor; // chord 音与前一音同时刻
      const elMidi = noteElMidi(el);
      if (elMidi === midi) {
        // voice 不符时罚一个大数：同 voice 的候选永远优先，实在没有再退让
        const voiceMismatch = voice !== undefined && noteVoice(el) !== voice;
        const dist = Math.abs(noteStart / divisions - beatInMeasure) + (voiceMismatch ? 100 : 0);
        if (best === null || dist < best.dist) best = { el, dist };
      }
      if (!isChord) cursor += dur;
    }
  }
  if (best === null) return null;
  // 偏移差超过一拍视为没找到（避免改错音）；voice 罚分后 >100 = 只剩异 voice 候选
  const offBy = best.dist >= 100 ? best.dist - 100 : best.dist;
  return offBy <= 1 ? best.el : null;
}

// ── 辅助 ──────────────────────────────────────────────────────────────────

/** 音符所属 voice（定位键的一部分：同拍同音高只能靠它区分）。 */
export function noteVoice(note: Element): string {
  return note.querySelector(':scope > voice')?.textContent?.trim() ?? '1';
}


const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
/** 升号进入顺序 F C G D A E B；降号顺序是它的倒序 */
const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];

/** 该音名在给定调号（fifths）下的默认变化音 */
export function alterForLetter(letter: string, fifths: number): number {
  if (fifths > 0) return SHARP_ORDER.slice(0, fifths).includes(letter) ? 1 : 0;
  if (fifths < 0) return [...SHARP_ORDER].reverse().slice(0, -fifths).includes(letter) ? -1 : 0;
  return 0;
}

/** 目标小节生效的调号（fifths）：从头走到该小节取最近声明。 */
export function keyFifthsAt(doc: Document, partIndex: number, measureNumber: string | number): number {
  const part = doc.querySelectorAll('part')[partIndex];
  let fifths = 0;
  if (!part) return fifths;
  for (const m of [...part.querySelectorAll(':scope > measure')]) {
    const f = Number(m.querySelector('attributes > key > fifths')?.textContent);
    if (Number.isFinite(f)) fifths = f;
    if (m.getAttribute('number') === String(measureNumber)) break;
  }
  return fifths;
}

/**
 * 音级平移（上/下移一条线或间）：音名走 C-D-E-F-G-A-B 循环，
 * 变化音按调号取默认——OMR 认错线/间时的标准修法，do 上去就是 re。
 * 成功返回新 midi。
 */
export function diatonicShift(note: Element, direction: 1 | -1, fifths: number): number | null {
  const pitch = note.querySelector(':scope > pitch');
  const step = pitch?.querySelector('step')?.textContent ?? '';
  const octave = Number(pitch?.querySelector('octave')?.textContent);
  const idx = LETTERS.indexOf(step);
  if (!pitch || idx < 0 || !Number.isFinite(octave)) return null;

  const nextIdx = idx + direction;
  const newLetter = LETTERS[((nextIdx % 7) + 7) % 7];
  const newOctave = octave + Math.floor(nextIdx / 7);
  const newAlter = alterForLetter(newLetter, fifths);
  const midi = 12 * (newOctave + 1) + STEP_SEMITONE[newLetter] + newAlter;
  if (midi < 12 || midi > 108) return null;

  writePitch(note, newLetter, newAlter, newOctave);
  return midi;
}

function writePitch(note: Element, step: string, alter: number, octave: number): void {
  const pitch = note.querySelector(':scope > pitch') as Element;
  const doc = note.ownerDocument;
  const set = (tag: string, value: string | null): void => {
    let el = pitch.querySelector(tag);
    if (value === null) {
      el?.remove();
      return;
    }
    if (!el) {
      el = doc.createElement(tag);
      // pitch 子元素顺序 schema 强制：step, alter, octave
      if (tag === 'step') pitch.prepend(el);
      else if (tag === 'alter') pitch.querySelector('step')?.after(el);
      else pitch.append(el);
    }
    el.textContent = value;
  };
  set('step', step);
  set('alter', alter === 0 ? null : String(alter));
  set('octave', String(octave));
  note.querySelector(':scope > accidental')?.remove();
}

/** 音符元素里实际写着的音名（显示用的唯一真相源）。 */
export function elSpelledName(note: Element): string | null {
  const pitch = note.querySelector(':scope > pitch');
  if (!pitch) return null;
  const step = pitch.querySelector('step')?.textContent ?? '';
  const alter = Number(pitch.querySelector('alter')?.textContent ?? 0);
  const octave = pitch.querySelector('octave')?.textContent ?? '';
  if (!step || octave === '') return null;
  const acc = alter >= 2 ? '𝄪' : alter === 1 ? '♯' : alter === -1 ? '♭' : alter <= -2 ? '𝄫' : '';
  return `${step}${acc}${octave}`;
}

/**
 * 音高平移（半音数）。拼写规则：降号调（fifths<0）用降号、升号调用升号、
 * C 大调按方向（升→♯、降→♭）；纯八度移动保持原拼写只动 octave。
 * 成功返回新 midi。
 */
export function shiftPitch(note: Element, semitones: number, fifths = 0): number | null {
  const midi = noteElMidi(note);
  if (midi === null) return null;
  const next = midi + semitones;
  if (next < 12 || next > 108) return null; // C0–C8 之外拒绝

  const pitch = note.querySelector(':scope > pitch') as Element;
  if (semitones % 12 === 0) {
    // 纯八度：B♭ 上八度还是 B♭，不重拼
    const step = pitch.querySelector('step')?.textContent ?? 'C';
    const alter = Number(pitch.querySelector('alter')?.textContent ?? 0);
    const octave = Number(pitch.querySelector('octave')?.textContent ?? 4);
    writePitch(note, step, alter, octave + semitones / 12);
    return next;
  }

  const useFlat = fifths < 0 || (fifths === 0 && semitones < 0);
  const [step, alter] = (useFlat ? SPELL_FLAT : SPELL_SHARP)[((next % 12) + 12) % 12];
  writePitch(note, step, alter, Math.floor(next / 12) - 1);
  return next;
}
