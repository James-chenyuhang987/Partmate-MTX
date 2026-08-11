import { describe, expect, it } from 'vitest';
import { fixZeroDurationRests, mergeMusicXml, naturalSort, pageStartMeasures } from './merge-musicxml.mjs';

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

  it('声部数相同的段按位置对齐——谱号识别噪声不再炸出新声部', () => {
    const { xml, merged, padded } = mergeMusicXml([
      movement([VOICE, PIANO], 4),
      // 第二页：谱号被 OMR 认错（G→C）、声部名丢失——特征全变但数量没变
      movement([{ id: 'P1', name: '', clef: 'C' }, { id: 'P2', name: '', clef: 'G' }], 5),
    ]);
    expect(merged).toBe(2);
    expect(padded).toBe(0); // 位置对齐：一个休止都不用垫
    expect(count(xml, /<part id="/g)).toBe(2); // 还是 2 个声部，没爆炸
    expect(count(partOf(xml, 'S1'), /<measure/g)).toBe(9);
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

describe('pageStartMeasures', () => {
  it('第 1 页取首小节，其后每个 new-page 取所在小节号', () => {
    const xml = '<score-partwise><part id="P1">'
      + '<measure number="1"><note/></measure>'
      + '<measure number="2"><note/></measure>'
      + '<measure number="3"><print new-page="yes"/><note/></measure>'
      + '<measure number="4"><note/></measure>'
      + '<measure number="7"><print new-page="yes" new-system="yes"/><note/></measure>'
      + '</part></score-partwise>';
    expect(pageStartMeasures(xml)).toEqual(['1', '3', '7']);
  });

  it('无 print 标记（单页/图片）返回仅首小节', () => {
    const xml = '<score-partwise><part id="P1"><measure number="1"/><measure number="2"/></part></score-partwise>';
    expect(pageStartMeasures(xml)).toEqual(['1']);
  });

  it('空文档返回空', () => {
    expect(pageStartMeasures('<score-partwise></score-partwise>')).toEqual([]);
  });
});

describe('fixZeroDurationRests', () => {
  const doc = (measures) =>
    `<score-partwise><part-list><score-part id="P1"/></part-list><part id="P1">${measures}</part></score-partwise>`;

  it('零时值整小节休止改写为满小节时值（跟踪 divisions 与拍号）', () => {
    const xml = doc(
      '<measure number="1"><attributes><divisions>8</divisions>'
      + '<time><beats>3</beats><beat-type>4</beat-type></time></attributes>'
      + '<note><pitch/><duration>24</duration></note></measure>'
      + '<measure number="2"><note><rest measure="yes"></rest><duration>0</duration><voice>1</voice></note></measure>',
    );
    const out = fixZeroDurationRests(xml);
    expect(out).not.toContain('<duration>0</duration>');
    expect(out).toContain('<duration>24</duration>'); // 8 divisions × 3 拍（3/4）
  });

  it('多声部各自跟踪 divisions；正常小节原样', () => {
    const xml = `<score-partwise><part id="P1"><measure number="1"><attributes><divisions>2</divisions></attributes><note><rest measure="yes"/><duration>0</duration></note></measure></part><part id="P2"><measure number="1"><attributes><divisions>4</divisions></attributes><note><pitch/><duration>16</duration></note></measure></part></score-partwise>`;
    const out = fixZeroDurationRests(xml);
    expect(out).toContain('<duration>8</duration>'); // P1: 2×4（默认 4/4）
    expect(out).toContain('<duration>16</duration>'); // P2 没动
  });
});
