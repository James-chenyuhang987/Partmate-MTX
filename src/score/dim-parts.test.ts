import { describe, expect, it } from 'vitest';
import { dimOtherParts, stafflinePartNames } from './dim-parts';

const NS = 'http://www.w3.org/2000/svg';

/**
 * 假 osmd：两行（system）× 四条谱表，其中 Piano 一个声部占两条谱表，
 * 且前两个声部同名（走 instrumentNames 去重）——"谱表数 ≠ 声部数"是真实
 * OMR 谱的常态，按声部数取模配对会错位，这个用例就是盯住它。
 */
function fakeOsmd(stafflineGroups: number): { osmd: never; groups: SVGGElement[] } {
  const voice1 = { Name: 'Voice' };
  const voice2 = { Name: 'Voice' };
  const piano = { Name: 'Piano' };
  const stavesPerSystem = [voice1, voice2, piano, piano];

  const container = document.createElement('div');
  const svg = document.createElementNS(NS, 'svg');
  const groups: SVGGElement[] = [];
  for (let i = 0; i < stafflineGroups; i++) {
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'staffline');
    svg.append(g);
    groups.push(g);
  }
  container.append(svg);

  const system = { StaffLines: stavesPerSystem.map((ins) => ({ ParentStaff: { ParentInstrument: ins } })) };
  const osmd = {
    container,
    Sheet: { Instruments: [voice1, voice2, piano] },
    GraphicSheet: { MusicPages: [{ MusicSystems: [system, system] }] },
  } as unknown as never;
  return { osmd, groups };
}

const opacities = (groups: SVGGElement[]): string[] => groups.map((g) => g.style.opacity);

describe('stafflinePartNames', () => {
  it('按绘制顺序（页→行→谱表）给出声部名，同名声部去重', () => {
    const { osmd } = fakeOsmd(8);
    expect(stafflinePartNames(osmd)).toEqual([
      'Voice', 'Voice 2', 'Piano', 'Piano',
      'Voice', 'Voice 2', 'Piano', 'Piano',
    ]);
  });
});

describe('dimOtherParts', () => {
  it('只淡化非选中声部的谱表分组（多谱表声部整体淡）', () => {
    const { osmd, groups } = fakeOsmd(8);
    dimOtherParts(osmd, 'Voice 2');
    expect(opacities(groups)).toEqual(['0.3', '', '0.3', '0.3', '0.3', '', '0.3', '0.3']);
  });

  it('再次调用会恢复上一次淡掉的分组', () => {
    const { osmd, groups } = fakeOsmd(8);
    dimOtherParts(osmd, 'Voice 2');
    dimOtherParts(osmd, 'Piano');
    expect(opacities(groups)).toEqual(['0.3', '0.3', '', '', '0.3', '0.3', '', '']);
  });

  it('分组数与模型对不上时全部恢复原样（宁可全不淡，也不能淡错声部）', () => {
    const { osmd, groups } = fakeOsmd(7);
    groups.forEach((g) => { g.style.opacity = '0.3'; });
    dimOtherParts(osmd, 'Voice');
    expect(opacities(groups)).toEqual(['', '', '', '', '', '', '']);
  });
});
