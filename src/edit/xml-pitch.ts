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

// ── 换声部（跨谱表搬音 / 切分支线）─────────────────────────────────────────
// OMR 把音归错行（上下两行串）是本质局限，事后只能人工改；这里提供
// 最小的手术工具：把选中音符搬到相邻谱表，或在本谱表内换到另一条分支线。

function measureOf(doc: Document, partIndex: number, measureNumber: string | number): Element | null {
  const part = doc.querySelectorAll('part')[partIndex];
  if (!part) return null;
  return [...part.querySelectorAll(':scope > measure')]
    .find((m) => m.getAttribute('number') === String(measureNumber)) ?? null;
}

/** 该声部在该小节生效的 divisions（声明可能在更早的小节）。 */
export function divisionsAt(doc: Document, partIndex: number, measureNumber: string | number): number {
  const part = doc.querySelectorAll('part')[partIndex];
  if (!part) return 1;
  let divisions = 1;
  for (const m of [...part.querySelectorAll(':scope > measure')]) {
    const d = Number(m.querySelector('attributes > divisions')?.textContent);
    if (Number.isFinite(d) && d > 0) divisions = d;
    if (m.getAttribute('number') === String(measureNumber)) break;
  }
  return divisions;
}

function gcd(a: number, b: number): number {
  let x = a;
  let y = b;
  while (y !== 0) [x, y] = [y, x % y];
  return x;
}

/**
 * 把某小节的 divisions 提升到能容纳 needed（取最小公倍数），整小节时值同步放大。
 *
 * 两个谱表的 divisions 常互不整除（本例源 12、目标 4），旧实现遇到就直接
 * 拒绝搬音——绝大多数音都动不了。提升 divisions 是 MusicXML 的标准做法。
 * 注意 divisions 会被后续小节继承：改完必须在下一小节补回原值，否则整份
 * 谱子从这里开始时值全错。
 */
function ensureDivisions(
  doc: Document, partIndex: number, measureNumber: string | number, needed: number,
): number {
  const current = divisionsAt(doc, partIndex, measureNumber);
  const scaled = (current * needed) / gcd(current, needed); // lcm
  if (scaled === current) return current;
  const factor = scaled / current;
  const measure = measureOf(doc, partIndex, measureNumber);
  if (!measure) return current;

  for (const el of measure.querySelectorAll('duration, offset')) {
    const value = Number(el.textContent);
    if (Number.isFinite(value)) el.textContent = String(value * factor);
  }
  const divEl = measure.querySelector('attributes > divisions');
  if (divEl) divEl.textContent = String(scaled);
  else {
    const div = doc.createElement('divisions');
    div.textContent = String(scaled);
    const attrs = measure.querySelector(':scope > attributes');
    if (attrs) attrs.prepend(div);
    else {
      const wrap = doc.createElement('attributes');
      wrap.append(div);
      measure.prepend(wrap);
    }
  }

  // 后续小节继承 divisions：在下一个没自己声明的小节里补回原值
  let next = measure.nextElementSibling;
  while (next && next.tagName !== 'measure') next = next.nextElementSibling;
  if (next && next.querySelector('attributes > divisions') === null) {
    const div = doc.createElement('divisions');
    div.textContent = String(current);
    const attrs = next.querySelector(':scope > attributes');
    if (attrs) attrs.prepend(div);
    else {
      const wrap = doc.createElement('attributes');
      wrap.append(div);
      next.prepend(wrap);
    }
  }
  return scaled;
}

/** 小节内走谱到末尾时的游标（divisions 单位）——插入前要先 backup 回头。 */
function cursorEnd(measure: Element): number {
  let cursor = 0;
  for (const el of [...measure.children]) {
    const dur = Number(el.querySelector(':scope > duration')?.textContent ?? 0);
    if (el.tagName === 'backup') cursor -= dur;
    else if (el.tagName === 'forward') cursor += dur;
    else if (el.tagName === 'note' && el.querySelector(':scope > chord') === null) cursor += dur;
  }
  return Math.max(0, cursor);
}

export function noteVoice(note: Element): string {
  return note.querySelector(':scope > voice')?.textContent?.trim() ?? '1';
}

/** 该声部最常用的 voice 号（主线）与次线（分支线）。 */
export function voicesOfPart(doc: Document, partIndex: number): { primary: string; secondary: string } {
  const part = doc.querySelectorAll('part')[partIndex];
  const counts = new Map<string, number>();
  for (const note of part?.querySelectorAll('note') ?? []) {
    const v = noteVoice(note);
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const primary = sorted[0]?.[0] ?? '1';
  const secondary = sorted.find(([v]) => v !== primary)?.[0]
    ?? String(Number(primary) + 1);
  return { primary, secondary };
}

/** 把音符原地变成等长休止：保住后续音的时间轴（直接删会让整小节前移）。 */
function convertToRest(note: Element): void {
  for (const tag of ['pitch', 'accidental', 'notations', 'lyric', 'beam', 'stem', 'tie', 'dot', 'notehead']) {
    note.querySelectorAll(`:scope > ${tag}`).forEach((el) => el.remove());
  }
  const rest = note.ownerDocument.createElement('rest');
  note.prepend(rest);
}

/** 删掉一个音符而不破坏时间轴（和弦音直接删；主音要么提升后继和弦音，要么变休止）。 */
function detachNote(note: Element): void {
  if (note.querySelector(':scope > chord') !== null) {
    note.remove();
    return;
  }
  const next = note.nextElementSibling;
  if (next?.tagName === 'note' && next.querySelector(':scope > chord') !== null) {
    next.querySelector(':scope > chord')?.remove(); // 后继和弦音升为主音，时长不变
    note.remove();
    return;
  }
  convertToRest(note);
}

/** 目标小节里该 voice 在该拍是否已被占用（用于决定搬进主线还是分支线）。 */
function voiceOccupiedAt(measure: Element, voice: string, beat: number, divisions: number): boolean {
  let cursor = 0;
  for (const el of [...measure.children]) {
    const dur = Number(el.querySelector(':scope > duration')?.textContent ?? 0);
    if (el.tagName === 'backup') { cursor -= dur; continue; }
    if (el.tagName === 'forward') { cursor += dur; continue; }
    if (el.tagName !== 'note') continue;
    const isChord = el.querySelector(':scope > chord') !== null;
    const start = isChord ? cursor - dur : cursor;
    if (noteVoice(el) === voice && el.querySelector(':scope > rest') === null) {
      const s = start / divisions;
      const e = (start + dur) / divisions;
      if (beat >= s - 0.01 && beat < e - 0.01) return true;
    }
    if (!isChord) cursor += dur;
  }
  return false;
}

/** 搬音结果：成功给出落到的 voice，失败给出人能看懂的原因 */
export type MoveResult = { ok: true; voice: string } | { ok: false; reason: string };

/**
 * 把选中音符搬到另一个声部（谱表）的同小节同拍。
 * 两边 divisions 互不整除时提升目标小节的 divisions（标准做法），
 * 只有装饰音（无时值）等真的搬不了的才拒绝。
 */
export function moveNoteToPart(
  doc: Document,
  from: { partIndex: number; measureNumber: string | number; beatInMeasure: number; midi: number; voice?: string },
  targetPartIndex: number,
): MoveResult {
  const note = findNoteEl(doc, from.partIndex, from.measureNumber, from.beatInMeasure, from.midi, from.voice);
  const target = measureOf(doc, targetPartIndex, from.measureNumber);
  if (!note) return { ok: false, reason: '找不到这个音符（重新点一下）' };
  if (!target) return { ok: false, reason: `目标谱表没有第 ${from.measureNumber} 小节` };

  const srcDiv = divisionsAt(doc, from.partIndex, from.measureNumber);
  const durUnits = Number(note.querySelector(':scope > duration')?.textContent ?? 0);
  if (note.querySelector(':scope > grace') !== null || durUnits <= 0) {
    return { ok: false, reason: '装饰音没有独立时值，搬不了（请在 MuseScore 处理）' };
  }
  // 源侧一律是整数（XML 里本来就是）：先换算到源 divisions 域
  const offsetSrc = Math.round(from.beatInMeasure * srcDiv);
  if (Math.abs(from.beatInMeasure * srcDiv - offsetSrc) > 0.01) {
    return { ok: false, reason: `这个音的位置对不上网格（第 ${from.beatInMeasure.toFixed(3)} 拍 × ${srcDiv}）` };
  }
  // 目标 divisions 提升到 lcm(源, 目标)，之后换算必为整数
  const tgtDiv = ensureDivisions(doc, targetPartIndex, from.measureNumber, srcDiv);
  const factor = tgtDiv / srcDiv;
  const newDur = durUnits * factor;
  const offsetUnits = offsetSrc * factor;
  if (!Number.isInteger(newDur) || !Number.isInteger(offsetUnits)) {
    return { ok: false, reason: `时值换算不出整数（${durUnits}×${factor}）` };
  }

  const clone = note.cloneNode(true) as Element;
  clone.querySelectorAll(':scope > chord, :scope > beam, :scope > notations, :scope > staff').forEach((el) => el.remove());
  const dur = clone.querySelector(':scope > duration');
  if (dur) dur.textContent = String(newDur);

  const { primary, secondary } = voicesOfPart(doc, targetPartIndex);
  const voice = voiceOccupiedAt(target, primary, from.beatInMeasure, tgtDiv) ? secondary : primary;
  const voiceEl = clone.querySelector(':scope > voice');
  if (voiceEl) voiceEl.textContent = voice;
  else {
    const v = doc.createElement('voice');
    v.textContent = voice;
    const anchor = clone.querySelector(':scope > type');
    if (anchor) anchor.before(v);
    else clone.append(v);
  }

  // 插到小节末尾：先 backup 回小节头，再 forward 到目标拍
  const at = target.querySelector(':scope > barline') ?? null;
  const insert = (el: Element): void => { if (at) at.before(el); else target.append(el); };
  const back = cursorEnd(target);
  if (back > 0) {
    const backup = doc.createElement('backup');
    const d = doc.createElement('duration');
    d.textContent = String(back);
    backup.append(d);
    insert(backup);
  }
  if (offsetUnits > 0) {
    const forward = doc.createElement('forward');
    const d = doc.createElement('duration');
    d.textContent = String(offsetUnits);
    forward.append(d);
    insert(forward);
  }
  insert(clone);
  detachNote(note);
  return { ok: true, voice };
}

/** 本谱表内把音符换到另一条分支线（改 voice；时间位置由游标决定，不受影响）。 */
export function switchNoteVoice(
  doc: Document,
  sel: { partIndex: number; measureNumber: string | number; beatInMeasure: number; midi: number; voice?: string },
): string | null {
  const note = findNoteEl(doc, sel.partIndex, sel.measureNumber, sel.beatInMeasure, sel.midi, sel.voice);
  if (!note) return null;
  const { primary, secondary } = voicesOfPart(doc, sel.partIndex);
  const next = noteVoice(note) === primary ? secondary : primary;
  const voiceEl = note.querySelector(':scope > voice');
  if (voiceEl) voiceEl.textContent = next;
  else {
    const v = doc.createElement('voice');
    v.textContent = next;
    const anchor = note.querySelector(':scope > type');
    if (anchor) anchor.before(v);
    else note.append(v);
  }
  return next;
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
