import { describe, expect, it } from 'vitest';
import { mergeMusicXml, naturalSort } from './merge-musicxml.mjs';

/** parts: [{id, name, clef?}]；octave 按声部序号区分，用于查"串声部" */
function movement(parts, measuresPerPart, { time } = {}) {
  const list = parts
    .map((p) => `<score-part id="${p.id}"><part-name>${p.name}</part-name></score-part>`)
    .join('');
  const body = parts.map((p, pi) => {
    const measures = Array.from({ length: measuresPerPart }, (_, i) => {
      const attrs = i === 0
        ? '<attributes><divisions>1</divisions>'
          + (time ? `<time><beats>${time[0]}</beats><beat-type>${time[1]}</beat-type></time>` : '')
          + (p.clef ? `<clef><sign>${p.clef}</sign></clef>` : '')
          + '</attributes>'
        : '';
      return `<measure number="${i + 1}">${attrs}<note><pitch><step>C</step><octave>${4 + pi}</octave></pitch><duration>4</duration></note></measure>`;
    }).join('');
    return `<part id="${p.id}">${measures}</part>`;
  }).join('');
  return `<?xml version="1.0"?><score-partwise><part-list>${list}</part-list>${body}</score-partwise>`;
}

const VOICE = { id: 'P1', name: 'Voice', clef: 'G' };
const PIANO = { id: 'P2', name: 'Piano', clef: 'F' };
const count = (xml, re) => (xml.match(re) ?? []).length;
const partOf = (xml, id) => xml.match(new RegExp(`<part id="${id}">[\\s\\S]*?</part>`))[0];

describe('naturalSort', () => {
  it('orders mvt2 before mvt10', () => {
    expect(naturalSort(['b.mvt10.mxl', 'b.mvt2.mxl', 'b.mvt1.mxl']))
      .toEqual(['b.mvt1.mxl', 'b.mvt2.mxl', 'b.mvt10.mxl']);
  });
});

describe('mergeMusicXml', () => {
  it('appends measures per part and renumbers the whole piece', () => {
    const { xml, merged, padded } = mergeMusicXml([
      movement([VOICE, PIANO], 23),
      movement([VOICE, PIANO], 40),
      movement([VOICE, PIANO], 41),
    ]);
    expect(merged).toBe(3);
    expect(padded).toBe(0);
    expect(count(xml, /<measure/g)).toBe(104 * 2);
    expect(count(xml, /number="104"/g)).toBe(2); // 全曲连续编号，每声部一次
    expect(count(xml, /<part-list>/g)).toBe(1);
    expect(count(xml, /<part id="S1">/g)).toBe(1);
    expect(xml).toContain('<part-name>Voice</part-name>');
  });

  it('keeps parts aligned (each part gets its own measures, not mixed)', () => {
    // Voice 全是 octave 4，Piano 全是 octave 5——合并后不能串
    const { xml } = mergeMusicXml([movement([VOICE, PIANO], 2), movement([VOICE, PIANO], 3)]);
    const p1 = partOf(xml, 'S1');
    const p2 = partOf(xml, 'S2');
    expect(count(p1, /<octave>4</g)).toBe(5);
    expect(count(p1, /<octave>5</g)).toBe(0);
    expect(count(p2, /<octave>5</g)).toBe(5);
  });

  it('声部数不一致的段照样合并，缺席声部垫整小节休止', () => {
    const { xml, merged, padded } = mergeMusicXml([
      movement([VOICE, PIANO], 10),
      movement([{ ...PIANO, id: 'P1' }], 5), // 钢琴独奏段（id 还重新编了）
      movement([VOICE, PIANO], 8),
    ]);
    expect(merged).toBe(3);
    expect(padded).toBe(5); // Voice 在独奏段垫了 5 小节
    const voice = partOf(xml, 'S1');
    const piano = partOf(xml, 'S2');
    // 两个声部小节数相同、时间轴对齐
    expect(count(voice, /<measure/g)).toBe(23);
    expect(count(piano, /<measure/g)).toBe(23);
    expect(count(voice, /<rest measure="yes"\/>/g)).toBe(5);
    expect(count(piano, /<rest/g)).toBe(0);
    // 独奏段的音进了 Piano 而不是 Voice（靠特征配对，不靠文档位置）
    expect(count(voice, /number="23"/g)).toBe(1);
  });

  it('新声部特征中途出现时，前缀垫休止', () => {
    const { xml, padded } = mergeMusicXml([
      movement([VOICE], 4),
      movement([VOICE, PIANO], 6),
    ]);
    expect(padded).toBe(4);
    const piano = partOf(xml, 'S2');
    expect(count(piano, /<measure/g)).toBe(10);
    expect(count(piano, /<rest measure="yes"\/>/g)).toBe(4);
  });

  it('垫的休止时值跟随拍号', () => {
    const { xml } = mergeMusicXml([
      movement([VOICE, PIANO], 2, { time: [3, 4] }),
      movement([VOICE], 2, { time: [3, 4] }),
    ]);
    // 3/4 → 每小节 3 个四分音符时值
    expect(count(partOf(xml, 'S2'), /<duration>3<\/duration>/g)).toBe(2);
  });

  it('single input passes through untouched', () => {
    const m = movement([VOICE], 5);
    expect(mergeMusicXml([m])).toEqual({ xml: m, merged: 1, padded: 0 });
  });
});
