import { describe, expect, it } from 'vitest';
import { mergeMusicXml, naturalSort } from './merge-musicxml.mjs';

function movement(parts, measuresPerPart, startNum = 1) {
  const body = parts.map((pid, pi) => {
    const measures = Array.from({ length: measuresPerPart }, (_, i) =>
      `<measure number="${startNum + i}"><note><pitch><step>C</step><octave>${4 + pi}</octave></pitch><duration>4</duration></note></measure>`,
    ).join('');
    return `<part id="${pid}">${measures}</part>`;
  }).join('');
  return `<?xml version="1.0"?><score-partwise><part-list>${parts.map((p) => `<score-part id="${p}"/>`).join('')}</part-list>${body}</score-partwise>`;
}

const count = (xml, re) => (xml.match(re) ?? []).length;

describe('naturalSort', () => {
  it('orders mvt2 before mvt10', () => {
    expect(naturalSort(['b.mvt10.mxl', 'b.mvt2.mxl', 'b.mvt1.mxl']))
      .toEqual(['b.mvt1.mxl', 'b.mvt2.mxl', 'b.mvt10.mxl']);
  });
});

describe('mergeMusicXml', () => {
  it('appends measures per part and renumbers the whole piece', () => {
    const m1 = movement(['P1', 'P2'], 23);
    const m2 = movement(['P1', 'P2'], 40);
    const m3 = movement(['P1', 'P2'], 41);
    const { xml, merged } = mergeMusicXml([m1, m2, m3]);
    expect(merged).toBe(3);
    // 每个声部 104 个小节，共 2 声部
    expect(count(xml, /<measure/g)).toBe(104 * 2);
    // 全曲连续编号：第 104 小节存在、且每声部各一次
    expect(count(xml, /number="104"/g)).toBe(2);
    // 骨架仍是合法结构：part-list 只留一份
    expect(count(xml, /<part-list>/g)).toBe(1);
    expect(count(xml, /<part id="P1">/g)).toBe(1);
  });

  it('keeps parts aligned (each part gets its own measures, not mixed)', () => {
    // P1 全是 octave 4，P2 全是 octave 5——合并后不能串
    const { xml } = mergeMusicXml([movement(['P1', 'P2'], 2), movement(['P1', 'P2'], 3)]);
    const p1 = xml.match(/<part id="P1">[\s\S]*?<\/part>/)[0];
    const p2 = xml.match(/<part id="P2">[\s\S]*?<\/part>/)[0];
    expect(count(p1, /<octave>4</g)).toBe(5);
    expect(count(p1, /<octave>5</g)).toBe(0);
    expect(count(p2, /<octave>5</g)).toBe(5);
  });

  it('stops merging at a movement with mismatched part count', () => {
    const { xml, merged } = mergeMusicXml([
      movement(['P1', 'P2'], 10),
      movement(['P1', 'P2'], 10),
      movement(['P1'], 99), // 声部数不对 → 这段和之后的都不并
    ]);
    expect(merged).toBe(2);
    expect(count(xml, /<measure/g)).toBe(20 * 2);
  });

  it('single input passes through untouched', () => {
    const m = movement(['P1'], 5);
    expect(mergeMusicXml([m])).toEqual({ xml: m, merged: 1 });
  });
});
