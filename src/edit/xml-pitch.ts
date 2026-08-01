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
const SPELL: Array<[string, number]> = [
  ['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0],
  ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0],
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
        const dist = Math.abs(noteStart / divisions - beatInMeasure);
        if (best === null || dist < best.dist) best = { el, dist };
      }
      if (!isChord) cursor += dur;
    }
  }
  // 偏移差超过一拍视为没找到（避免改错音）
  return best !== null && best.dist <= 1 ? best.el : null;
}

/** 音高平移（半音数），回写 pitch 并清掉显示用 accidental。成功返回新 midi。 */
export function shiftPitch(note: Element, semitones: number): number | null {
  const midi = noteElMidi(note);
  if (midi === null) return null;
  const next = midi + semitones;
  if (next < 12 || next > 108) return null; // C0–C8 之外拒绝

  const pitch = note.querySelector(':scope > pitch') as Element;
  const [step, alter] = SPELL[((next % 12) + 12) % 12];
  const octave = Math.floor(next / 12) - 1;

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
  return next;
}
