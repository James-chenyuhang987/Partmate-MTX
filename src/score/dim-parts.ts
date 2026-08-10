/**
 * 非选中声部变淡：直接给 OSMD 画出的每条 staffline 分组设 opacity。
 *
 * 早先的做法是按小节 boundingBox 盖半透明白矩形，但盒子只框住谱表本身——
 * 符梁、连谱括号、跨小节连线、谱表外的歌词延长线都在盒子外面，于是"有的时候
 * 遮不全"（黑的符梁压在淡掉的音符上）。改成对分组本身设透明度后，组里所有
 * 图元一起淡，几何上不可能漏。
 *
 * staffline 分组与 GraphicSheet 里的 StaffLines 是同一趟绘制产生的，顺序一致，
 * 因此按序配对即可拿到"这条谱表属于哪个声部"，不依赖行列朝向或声部数整除。
 *
 * 注意：osmd.render() 会重建 SVG，调用方需在重渲染后重新调用（main.ts 已做）。
 */
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { basePartName, instrumentNames } from './parser';

type AnyObj = Record<string, any>;

/** 非选中声部的不透明度：还看得见走向，但明显退到背景里 */
const DIM_OPACITY = '0.3';

/** 各条 staffline 依绘制顺序对应的声部名（与 SVG 里的 g.staffline 一一对齐）。 */
export function stafflinePartNames(osmd: OpenSheetMusicDisplay): string[] {
  const anyOsmd = osmd as unknown as AnyObj;
  const instruments: AnyObj[] = anyOsmd.Sheet?.Instruments ?? [];
  const names = instrumentNames(instruments);
  const nameOf = new Map<AnyObj, string>(instruments.map((ins, i) => [ins, names[i]]));

  // 绘制顺序：页 → 行（MusicSystem）→ 该行的各条谱表
  const out: string[] = [];
  for (const page of anyOsmd.GraphicSheet?.MusicPages ?? []) {
    for (const system of page?.MusicSystems ?? []) {
      for (const line of system?.StaffLines ?? []) {
        out.push(nameOf.get(line?.ParentStaff?.ParentInstrument) ?? '');
      }
    }
  }
  return out;
}

export function dimOtherParts(osmd: OpenSheetMusicDisplay, partName: string): void {
  const anyOsmd = osmd as unknown as AnyObj;
  const svg: SVGSVGElement | null = anyOsmd.container?.querySelector?.('svg') ?? null;
  if (!svg) return;

  const groups = svg.querySelectorAll<SVGGElement>('g.staffline');
  const parts = stafflinePartNames(osmd);
  // 对不上就整体恢复原样：宁可全不淡，也不能淡错声部
  if (groups.length !== parts.length) {
    groups.forEach((g) => { g.style.opacity = ''; });
    return;
  }
  // 虚拟声部（同行双音拆出的 X·上/X·下）共用一条谱表：映射回真实声部名，
  // 整行保持清晰——物理上没法只淡半行，而且看得见同伴的线才像真视唱
  const target = basePartName(partName);
  groups.forEach((g, i) => {
    g.style.opacity = parts[i] === target ? '' : DIM_OPACITY;
  });
}
